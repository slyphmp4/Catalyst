#!/usr/bin/env bash
# Run only under xvfb-run. Use synthetic profiles and never start the fixtures.
set -euo pipefail
profile=$(mktemp -d "$RUNNER_TEMP/catalyst-window-XXXXXX")
output="$RUNNER_TEMP/catalyst-screens"
mkdir -p "$output" "$profile/servers"/{hybrid,proxy,hub}
cat > "$profile/servers.json" <<JSON
[
  {"id":"hybrid","name":"Survival","framework":"Cardboard","version":"26.4","serverPath":"$profile/servers/hybrid","status":"Offline","ramMB":2048,"players":"0/20","jarFile":"fabric-server-launch.jar"},
  {"id":"proxy","name":"Gateway","framework":"Velocity","version":"3.5.1","serverPath":"$profile/servers/proxy","status":"Offline","ramMB":1024,"players":"0/100"},
  {"id":"hub","name":"Lobby","framework":"Paper","version":"26.4","serverPath":"$profile/servers/hub","status":"Offline","ramMB":2048,"players":"0/20"}
]
JSON
cat > "$profile/servers/proxy/velocity.toml" <<'TOML'
bind="127.0.0.1:25577"
motd="Native UI checks"
show-max-players=100
online-mode=true
player-info-forwarding-mode="modern"
[servers]
try=[]
TOML
target/debug/catalyst --data-dir "$profile" &
pid=$!
trap 'kill "$pid" || true' EXIT
window=$(timeout 50 xdotool search --sync --onlyvisible --name '^Catalyst$' | head -1)
xdotool windowfocus --sync "$window"
capture_window() {
  sleep 2
  kill -0 "$pid"
  import -window "$window" "$output/$1.png"
}
open_command() {
  xdotool key --clearmodifiers ctrl+k
  sleep 1
  xdotool type --delay 100 "$1"
  sleep 1
  xdotool key Return
}
capture_window home
xdotool key --clearmodifiers ctrl+k
capture_window palette
xdotool type --delay 100 "open survival"
sleep 1
xdotool key Return
capture_window cardboard
open_command "open gateway"
capture_window velocity
open_command "create new"
capture_window create
xdotool key Escape
kill -0 "$pid"
# Require a visible response, including navigation after the search closes.
for state in palette cardboard velocity create; do
  changed=$(compare -metric AE "$output/home.png" "$output/$state.png" null: 2>&1 || true)
  echo "$state changed $changed pixels"
  awk -v n="$changed" 'BEGIN {exit !(n+0>2000)}'
done
