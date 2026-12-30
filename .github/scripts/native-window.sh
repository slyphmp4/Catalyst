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
launch_window() {
  target/debug/catalyst --data-dir "$profile" &
  pid=$!
  trap 'kill "$pid" || true' EXIT
  window=$(timeout 50 xdotool search --sync --onlyvisible --name '^Catalyst$' | head -1)
  xdotool windowfocus --sync "$window"
}
stop_window() {
  kill "$pid"
  wait "$pid" || true
  trap - EXIT
}
printf '%s\n' '{"theme":"light","hideAddresses":true}' > "$profile/desktop.json"
launch_window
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
# Save the native indicator in motion for visual review. Sample only the
# tab strip, and don't tie functional pass/fail to the runner's GPU speed.
xdotool mousemove --window "$window" 310 100
xdotool mousedown 1 mouseup 1
for n in {0..7}; do
  import -window "$window" -crop 960x52+105+76 +repage "$output/motion-$n.png"
  sleep 0.02
done
capture_window mods
click_at 448 100
capture_window plugins
click_at 575 100
capture_window files
click_at 857 100
capture_window analytics
click_at 998 100
capture_window settings
xdotool mousemove --window "$window" 501 536 click --repeat 6 --delay 100 5
capture_window components
open_command "open gateway"
capture_window velocity
click_at 825 100
capture_window properties
# Filter by the raw key so the row stays in reach when other properties change.
click_at 900 186
xdotool type --delay 100 "motd"
sleep 1
click_at 950 274
xdotool key --clearmodifiers ctrl+a
xdotool type --delay 50 "Gateway test"
capture_window edited
click_at 996 674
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
# Escape cancels the first step, regardless of the dialog height.
xdotool key --clearmodifiers Escape
sleep 1
open_command "servers"
capture_window servers
open_command "settings"
capture_window preferences
kill -0 "$pid"
# Require a visible response, including navigation after the search closes.
expect_change() {
  local changed
  changed=$(compare -metric AE "$output/$1.png" "$output/$2.png" null: 2>&1 || true)
  echo "$1 -> $2 changed $changed pixels"
  awk -v n="$changed" 'BEGIN {exit !(n+0>2000)}'
}
for state in palette cardboard mods plugins settings components velocity network properties create; do
  expect_change home "$state"
done
expect_change create servers
expect_change servers preferences

# Exercise a compact dark window with a name long enough to compete with
# both the status in the header and the Start button on the dashboard.
stop_window
printf '%s\n' '{"theme":"dark","hideAddresses":true}' > "$profile/desktop.json"
jq '.[0].name = "Survival — Северный архипелаг / Карта для друзей, сезон 26.4"' "$profile/servers.json" > "$profile/test-servers.json"
mv "$profile/test-servers.json" "$profile/servers.json"
# The first pass captured the missing-data view. Load a short synthetic
# history after shutdown for the chart and performance tabs.
analytics="$profile/servers/hybrid/plugins/CatalystAnalytics/data"
mkdir -p "$analytics"
jq -n '
  [2,3,7,5,4,6,9,12,10,7,9,8] | to_entries |
  map({timestamp: ((1700000000 + 300 * .key) | todateiso8601), players: .value,
       tps: (20 - .value / 20), mspt: (4 + .value), usedMB: (640 + 16 * .value), maxMB: 2048}) as $data |
  {lastUpdated: $data[-1].timestamp,
   overview: {currentOnline: 8, peakOnline: 12, currentTps: 19.6, currentMspt: 12,
              memoryUsedMB: 768, memoryMaxMB: 2048, serverStartTime: $data[0].timestamp},
   timeline: $data, tps: $data, mspt: $data, memory: $data}
' > "$analytics/analytics.json"
launch_window
capture_window dark-home
xdotool windowsize --sync "$window" 820 550
capture_window compact-home
test "$(identify -format '%wx%h' "$output/compact-home.png")" = 820x550
open_command "open survival"
capture_window compact-overview
click_at 740 100
capture_window compact-settings
click_at 88 100
click_at 430 100
click_at 88 100
capture_window compact-return
expect_change compact-overview compact-settings
expect_change compact-settings compact-return
click_at 630 100
capture_window compact-history
xdotool windowsize --sync "$window" 1170 770
capture_window history
click_at 558 159
capture_window performance
expect_change history performance

# Check side-by-side and overlay layouts in a synthetic profile. No
# provider key, outgoing messages or running servers are needed.
stop_window
printf '%s\n' '{"enabled":true}' > "$profile/ai_assistant_settings.json"
launch_window
capture_window assistant-closed
open_command "open ai assistant"
capture_window assistant
expect_change assistant-closed assistant
xdotool windowsize --sync "$window" 820 550
capture_window compact-assistant
kill -0 "$pid"
