#!/usr/bin/env bash
# Install glm-switch on the head Spark: the command in ~/bin, the page in ~/glm-switch-web, the service glm-switch-web.
#   ./install.sh            install or update (keeps an existing config)
# Needs root for the systemd unit: ROOT_CMD from the config ("sudo -n" or bin/rootsh).
set -euo pipefail
HERE=$(cd "$(dirname "$0")" && pwd)
CONF=$HOME/.config/glm-switch/config.env
WEBDIR=$HOME/glm-switch-web

if [[ ! -f "$CONF" ]]; then
  mkdir -p "$(dirname "$CONF")" && cp "$HERE/config.example.env" "$CONF"
  echo "Wrote $CONF from the example: fill in this cluster's values, then run ./install.sh again."; exit 1
fi
source "$CONF"
install -Dm755 "$HERE/bin/glm-switch" "$HOME/bin/glm-switch"
install -Dm755 "$HERE/web/glm-switch-web.py" "$WEBDIR/glm-switch-web.py"
install -Dm644 "$HERE/web/glm-switch-web.html" "$WEBDIR/glm-switch-web.html"
install -Dm644 "$HERE/web/classic.html" "$WEBDIR/classic.html"
install -Dm644 "$HERE/web/reports.html" "$WEBDIR/reports.html"
install -Dm644 "$HERE/web/history.py" "$WEBDIR/history.py"
rm -rf "$WEBDIR/static" && cp -R "$HERE/web/static" "$WEBDIR/static"  # stylesheet, script, fonts, gauges
sed -e "s|@USER@|$(id -un)|" -e "s|@WEBDIR@|$WEBDIR|g" "$HERE/systemd/glm-switch-web.service" > /tmp/glm-switch-web.service
if [[ -n "${DSV4_DIR:-}" ]]; then
  # DeepSeek's service. Not enabled here: glm-switch enables the chosen model's service and disables the other's.
  # Exception: DeepSeek running by hand with its service off would leave a reboot with no model, so enable it then.
  [[ -f "$DSV4_DIR/.env.dspark" ]] || { echo "DSV4_DIR=$DSV4_DIR has no .env.dspark: set up the DeepSeek recipe first"; exit 1; }
  wait=${WAIT_FOR_WORKERS:-$HOME/glm53-service/wait-for-worker.sh}; [[ -x $wait ]] || wait=/bin/true
  sed -e "s|@USER@|$(id -un)|g" -e "s|@DSV4_DIR@|$DSV4_DIR|g" -e "s|@WAIT_FOR_WORKERS@|$wait|" "$HERE/systemd/dsv4.service" > /tmp/dsv4.service
  ${ROOT_CMD:-sudo -n} sh -c "install -m644 /tmp/dsv4.service /etc/systemd/system/ && systemctl daemon-reload"
  rm -f /tmp/dsv4.service
  # systemd starts DeepSeek, not docker: containers that restart themselves at boot would race the service
  grep -q '^DSPARK_RESTART_POLICY=' "$DSV4_DIR/.env.dspark" || printf '\n# glm-switch: the dsv4 service starts DeepSeek at boot\nDSPARK_RESTART_POLICY=no\n' >> "$DSV4_DIR/.env.dspark"
  if docker ps -q --filter name=deepseek-v4-flash-vllm-dspark | grep -q . && [[ "$(systemctl is-enabled dsv4 2>/dev/null)" != enabled ]] \
     && [[ "$(systemctl is-enabled glm53 2>/dev/null)" != enabled ]]; then
    ${ROOT_CMD:-sudo -n} systemctl enable dsv4 >/dev/null 2>&1 && echo "DeepSeek is serving: enabled dsv4 so a reboot brings it back"
  fi
fi
${ROOT_CMD:-sudo -n} sh -c "install -m644 /tmp/glm-switch-web.service /etc/systemd/system/ && systemctl daemon-reload && systemctl enable glm-switch-web && systemctl restart glm-switch-web"
rm -f /tmp/glm-switch-web.service
echo "Installed. Status: $HOME/bin/glm-switch status · page: http://<this host>:${WEB_PORT:-8891}/"
