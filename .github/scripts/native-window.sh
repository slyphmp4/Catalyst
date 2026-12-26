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
mkdir -p "$profile/servers/hybrid/.catalyst"
cat > "$profile/servers/hybrid/.catalyst/cardboard.json" <<'JSON'
{"game":"26.4","loader":"0.20.1","installer":"1.1.1","info":{"source":"fork","version":"26.4.3","api":"0.170.0+26.4.1"},"systems":[{"projectId":"P7dR8mSH","versionId":"fixture"},{"projectId":"SVKv1SZo","versionId":"bundled"}]}
JSON
printf 'online-mode=true\nserver-port=25590\n' > "$profile/servers/hub/server.properties"
printf '%064d' 0 > "$profile/servers/proxy/forwarding.secret"
cat > "$profile/servers/proxy/velocity.toml" <<'TOML'
bind="127.0.0.1:25577"
motd="Native UI checks"
show-max-players=100
online-mode=true
player-info-forwarding-mode="modern"
forwarding-secret-file="forwarding.secret"
[servers]
try=[]
[forced-hosts]
[advanced]
compression-level=-1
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
click_at() {
  xdotool mousemove --window "$window" "$1" "$2" click 1
}
capture_window home
xdotool key --clearmodifiers ctrl+k
capture_window palette
xdotool type --delay 100 "open survival"
sleep 1
xdotool key Return
capture_window cardboard
click_at 310 100
capture_window mods
click_at 448 100
capture_window plugins
click_at 998 100
capture_window settings
xdotool mousemove --window "$window" 501 536 click --repeat 6 --delay 100 5
capture_window components
open_command "open gateway"
capture_window velocity
click_at 825 100
capture_window properties
click_at 950 548
xdotool key --clearmodifiers ctrl+a
xdotool type --delay 50 "Gateway test"
capture_window edited
click_at 996 260
capture_window saved
grep -Fq 'Gateway test' "$profile/servers/proxy/velocity.toml"
click_at 505 100
capture_window network
click_at 1022 340
capture_window linked
jq -e '.networks[0].backends[0].id=="hub"' "$profile/velocity-networks.json"
grep -Eq '^online-mode=false' "$profile/servers/hub/server.properties"
click_at 1022 340
capture_window detached
jq -e '[.networks[].backends[]] == []' "$profile/velocity-networks.json"
grep -Eq '^online-mode=true' "$profile/servers/hub/server.properties"
grep -Eq '^server-port=25590' "$profile/servers/hub/server.properties"
open_command "create new"
capture_window create
xdotool key Escape
kill -0 "$pid"
# Require a visible response, including navigation after the search closes.
for state in palette cardboard mods plugins settings components velocity network properties create; do
  changed=$(compare -metric AE "$output/home.png" "$output/$state.png" null: 2>&1 || true)
  echo "$state changed $changed pixels"
  awk -v n="$changed" 'BEGIN {exit !(n+0>2000)}'
done
