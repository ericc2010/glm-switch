# glm-switch · Spark Performance Dyno

Switch a [TensorFold GLM-5.3](https://github.com/MiaAI-Lab/GLM-5.3-Flash-EXL3-2x-DGX-Sparks-TensorFold) cluster of
DGX Sparks between the **normal** weights and the **Ablit** weights (`ABLIT=0` / `ABLIT=1`), from a command or a web page,
and watch the cluster while it runs: tokens/s, GPU, memory pool, the ring cables, every client request, and an
all-time tally.

![The Spark Performance Dyno page](docs/screenshot.png)

| A switch in progress | A stalled engine | On a phone |
|---|---|---|
| ![Switching](docs/switching.png) | ![Stalled](docs/stalled.png) | ![Phone](docs/phone.png) |

Both weights serve under the same model name, so clients (Atlas, Hermes, ...) need no change when you switch.

Built and used on a 3-Spark cluster (TP=3) with TensorFold 0.6; the recipe's 2-Spark setup works the same, with one worker
in the config. It reads only TensorFold's `/health`, the kernel's socket counters and sysfs, so it needs nothing installed
beyond Python 3 and ssh. MIT licensed (fonts under the SIL OFL, see `web/static/fonts/`).

## What's in it

| Path | What it does |
|---|---|
| `bin/glm-switch` | The command: `status`, `weights`, `normal`, `ablit`, `restart`, `conns`, `drop`, `diag` |
| `web/glm-switch-web.py` + `.html` | The web page (port 8891): status, live numbers, every Spark, client connections, downloads, switch and unstick buttons, a timer |
| `web/static/` | The page's look: the "Spark Performance Dyno" design (theme tokens, SVG gauges, local fonts; see `web/static/CREDITS.md`) |
| `web/classic.html` | The plain-cards page the Dyno design replaced, still served at `/classic` |
| `systemd/glm-switch-web.service` | Runs the page at boot (the installer fills in the user and path) |
| `bin/rootsh` | Runs a command as root through docker, for Sparks where sudo has no password (see below) |
| `config.example.env` | The cluster's own values: copy it to `~/.config/glm-switch/config.env` |
| `install.sh` | Installs or updates everything on the head Spark |

## Install (on the head Spark)

1. `git clone` this repo on the head, then run `./install.sh`. The first run copies the example config and stops.
2. Fill in `~/.config/glm-switch/config.env`: the workers' ssh targets, the page's addresses and the Sparks' names.
3. Run `./install.sh` again. Then open `http://<head>:8891/`.

Requirements:
- The glm53 systemd service runs the recipe (`start.sh` or `start-tp3.sh`).
- The head can ssh to every worker with a key.
- Root through `sudo -n`, or `ROOT_CMD=$HOME/bin/rootsh` (copy `bin/rootsh` there) when the user is in the docker group.
- For Ablit: `HF_TOKEN=` in the recipe's `.env`, and the weights on every Spark (`ABLIT=1 TP=3 scripts/prepare.sh`).

## Using it

**The page:** press **Switch to Normal** or **Switch to Ablit** and confirm. A stopwatch, a progress bar and the current
step show until the model answers again (usually 3–4 minutes).

**The command:**

```
glm-switch status            # which weights are serving, and whether the cluster is up
glm-switch weights           # which weights are complete on every Spark
glm-switch ablit             # switch to Ablit (refuses while requests run)
glm-switch normal --force    # switch even if requests are running (they are cut off)
glm-switch conns             # the clients connected to the model: streaming, waiting for a reply, or idle
glm-switch drop 192.0.2.16:59466  # close one client's connection: the server cancels that request only
glm-switch drop all          # free every slot without reloading the model
glm-switch restart --force   # reload the weights now serving (2–3 min, every request is cut off)
glm-switch diag              # save metrics, connections and every Spark's logs to ~/glm-diag/diag-<time>.tar.gz
```

## When a request is stuck

The page's **Requests** card lists every client connection. *Waiting for reply* means nothing but the HTTP headers has
been sent back yet: the request is in its prompt (prefill), queued, or a non-streaming request still being answered;
one waiting over 2 minutes is flagged. *Reply paused* is a reply of over 4 KB that has not moved for 3 s; the
server closes a chat connection when its reply ends, so an open one is still being answered (a pause while another
prompt loads is normal). *Client gone* means the client hung up but the server has not noticed yet.
A count of requests the server holds beyond the listed connections is shown too, once it has lasted two readings,
since a request that ends between the count and the connection scan is not one (the client is gone, or the request
came from the head itself). The **Unstick** card goes from least to most disruptive:

1. **Drop** (one request) or **Drop all**: closes the connection(s) from the head (`ss -K`, as root). TensorFold checks
   between prompt chunks and decode rounds whether the client is still there, so it cancels the request within a few
   seconds and frees the slot; other requests keep going. The client sees a connection error and may retry. Drop all
   leaves connections from the head itself alone, and both refuse while a switch or restart runs (its test request).
2. **Restart model**: if a dropped request still counts as running after about 30 s, the server is stuck somewhere it
   doesn't check for cancels (a collective between the Sparks, for example). This restarts glm53 on the same weights and
   sends a test question, like a switch without the change; it refuses if the config names other weights than those
   serving (that would be a switch: use `glm-switch normal|ablit`). When the process is up but its API has not
   answered for 15 minutes past its start, the page says *Not answering* and this button is the remedy.
3. **Capture diagnostics** (any time, best while it's stuck): two metrics readings 5 s apart, the connections, the
   glm53 journal, and from every Spark the GPU, ring link counters, `dmesg` and the model log. The last 20 bundles are kept.

**Is a long prompt loading, or is the engine stuck?** The server's own counters can't say: a prompt's cache rows are
taken when it is admitted and nothing else moves until it is done. The ring cables can: the Sparks exchange the
engine's work over them as RDMA, which the InfiniBand counters (`/sys/class/infiniband/*/ports/1/counters`) see.
A prompt being read moves about 2.3 GB/s on 3 Sparks, one reply being written about 0.5 GB/s, an idle engine nothing.
The page shows the rate under Live, labels waiting requests *prompt loading* or *engine stalled* (below
`CABLE_PREFILL_MB_S`, default 1000, for 30 s with a prompt filling; or nothing moving with replies held), and
`glm-switch status` prints a 1-second reading. A stall is a real hang: Drop the waiting request, and restart if the
held count doesn't fall.

The state of a connection comes from the kernel's TCP counters (`ss -i`): a request has begun when the last receive
is newer than the last one seen, and the bytes sent since then say whether a reply is under way. The bytes sent before
the current request are remembered in `/tmp/glm-switch-conns.state`. A very long prompt legitimately waits for minutes
(about 2.5k prompt tokens/s on 3 Sparks, less while others decode).

## The page

`http://<head>:8891/` is a one-screen dashboard in the Spark Performance Dyno design: a throughput dial with the
recorded peak marked, mean GPU and pool-free gauges, the request count and the ring-cable reading with what the engine
is doing, a ten-minute throughput trace, the room's temperature and humidity (optional, below), a card per Spark (click
one for details), the client requests with a Drop button each (a client stays listed, dashed, for 30 s between its
requests), the Normal/Ablit profiles with their switch buttons (Ablit's carries a warning), the Unstick menu
(diagnostics, drop all, restart, in that order), the last switch's log and the all-time totals. A switch or restart
shows a timer strip with the step it is on; a stalled engine shows a red strip. Four colour themes under the gear
(remembered per browser). Everything is served by the head itself, fonts included, so it works with no internet.
`/classic` is the previous plain page on the same data.

**Room climate (optional).** Set `ROOM_URL` to a temperature and humidity sensor and the head reads it every 10 s:
either a JSON API (`{"temp_f": 73.38, "temp_c": 22.99, "humidity": 34.87}`; `temp_c` alone is converted) or a web page
that shows the values as text, such as `73.6°F` and `36% humidity`. The panel shows both on scales with a green zone between amber and red bands, the hour's
low to high, and a trend line over the green zone. Set the zones with `ROOM_TEMP_GREEN_F`, `ROOM_TEMP_WARN_F`,
`ROOM_RH_GREEN` and `ROOM_RH_WARN` ("low high", °F and % relative humidity). The defaults suit a DGX Spark: NVIDIA
rates it for 41-86 °F (5-30 °C) and 10-90 % humidity, non-condensing, so those are the red lines (`_WARN`), and green
is 50-80 °F and 20-80 %. A reading older than 60 s shows as stale. The readings are also recorded for Reports (31 days): a Room climate section
with temperature and humidity charts over the green zone, the hour's or month's means and peaks, the share of time in
the green zone, and room rows in View data and the CSV.

## How often it looks

A fast sampler reads `/health` and the ring cables' counters every second (one GET to localhost and four sysfs
files); tokens/s and the cable rate shown are means over the last 4 s. A slow sampler does the rest (`ss`, ssh to the
workers, `glm-switch status`) every 5 s, the Spark rows every 15 s. The page fetches the cached status every 2 s and
glides the meters between readings.

## All-time totals

The model server's counters start over at every restart, so the page keeps their sum: requests, prompt tokens and
generated tokens all time, and the peak tokens/s seen (the fastest 5-second window, all streams together). They live
in `~/.local/state/glm-switch/totals.json` on the head, written as they change; a model restart while the page service
is down loses at most what the old run did after the last reading. Delete the file to start over. **Reset peak** under
the throughput dial (or *reset* on `/classic`) forgets the recorded peak alone, so the next 5-second window sets a new
one; the counts are kept.

**API spend avoided.** The strip under the overview line prices those all-time tokens at a cloud API's list price:
new prompt tokens as input, prompt tokens the engine served from its cache as cache reads (about 90% of them, since
agents resend the same context every turn), generated tokens as output. It backfills itself, since it is computed from the saved totals,
and climbs live while the engine works. It also shows the rate over the last 10 minutes in dollars per hour, the
prompt and generated sides, and the figure since the model last started. **Compare** picks the cloud model (Claude
Sonnet 5.5 by default; Opus 5.5, Haiku 5.5, GPT-5.5, GPT-5 mini and GLM-5.3-Flash on Z.ai are listed too), remembered
in each browser. The prices are `API_RATES` in `config.env` (see the example), so they can be updated without a code
change. Cached tokens are counted since 29 Oct 2026; before that they are estimated from the current share.

**For other tools:** `GET /api/status` returns everything as JSON. `state` is one of `up`, `starting`, `switching`,
`down` or `failed`; `totals` holds the all-time counts.

## Reports

`/reports` (the **Reports** tab) shows history over 1 h, 6 h, 24 h, 7 d or 30 d: generated tokens, completed requests,
throughput, and each Spark's GPU utilization and temperature, with a node filter, a data table and CSV export. The page
records it itself, whether or not a browser is open: the samplers it already runs feed one-minute aggregates into
`~/.local/state/glm-switch/history.sqlite3` (SQLite from Python's standard library), kept 31 days, about 25 MB.

- Tokens and requests are exact increments of the server's counters between readings a second apart, counted the same
  way as the all-time totals. Across a gap (the model down, `/health` not answering, the page restarting) nothing is
  credited; the gap stays blank rather than being spread or filled with zeros. Zero means nothing ran.
- GPU readings come every ~20 s while the model is up; each stands for the time until the next, at most 30 s.
- Every bucket carries its coverage, so a partly observed hour says so. Nothing before the first recorded minute exists.
- `GET /api/reports?range=1h|6h|24h|7d|30d` returns it as JSON (`report` follows the Reports v1.1 history contract,
  `mode: historical`). Tests: `python3 -m unittest discover -s tests`.

## Two models: GLM-5.3-Flash and DeepSeek V4 Flash

With `DSV4_DIR` in the config (the MiaAI-Lab DeepSeek V4 Flash DSpark recipe's folder, its `.env.dspark` set up for
three Sparks), `install.sh` installs a `dsv4` service beside `glm53` and the page shows four profiles: each model with
its Normal and Ablit weights. One model runs at a time.

- `glm-switch use deepseek` / `glm-switch use glm ablit`: switch model (the weights default to that model's last choice).
  `glm-switch normal|ablit` switch the serving model's weights. DeepSeek's Ablit is its official weights plus an
  18 KiB refusal direction applied at load (`ABLITERATED=` in `.env.dspark`).
- Only the chosen model's service is enabled, so a reboot brings back that model; `dsv4` conflicts with `glm53`, so
  systemd never runs both. Between models the switch waits until every Spark has its memory back.
- Clients keep the same address. Give every model the names your clients send (DeepSeek: `SERVED_MODEL_NAME` in
  `.env.dspark`, space-separated aliases) and the agents need no change when the model changes.
- The page reads vLLM's `/metrics` into the same fields as TensorFold's `/health`, so the Live card, totals and Reports
  work on either model. A DeepSeek switch takes about 5-10 minutes warm; the first start after an update compiles for
  15 minutes or more.

## What a switch does

1. Refuses if another switch is running, a download is running (`prepare.sh`), requests are running (unless `--force`),
   or the target weights aren't complete at the pinned revision on every Spark.
2. Sets `ABLIT=` in GLM's `.env` (keeping `HF_TOKEN`) or `ABLITERATED=` in DeepSeek's `.env.dspark`, and refuses if
   something else overrides it.
3. Stops every model, waits for the memory, enables only the target model's service, starts it and waits until it answers. A crashed start is caught within about 10 seconds.
4. Checks that the container really loaded the target weights, and sends one test question.
5. If anything fails, it goes back to the weights that were serving before.

It logs to `~/glm-switch.log` and holds `/tmp/glm-switch.lock`. It ignores a closed ssh session, so a switch never stops
halfway.

## Safety

- The page accepts only the host names in `WEB_HOSTS`, which blocks DNS rebinding.
- A switch needs the `X-GLM-Switch: 1` header and a JSON body, so another website can't trigger one.
- There is **no password**. Anyone who can reach the page can switch, as with the model's own API. Keep it on your LAN or
  tailnet.
- `bin/rootsh` gives root to anyone in the docker group. Docker's group already means that; the script only makes it
  convenient.

Add to the glm53 unit: `SuccessExitStatus=130`. The recipe's `start.sh` exits 130 on a clean stop, which systemd would
otherwise count as a failure.
