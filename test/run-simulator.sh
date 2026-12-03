#!/usr/bin/env bash
set -euo pipefail
platform=$1
native_version=${2:-current}
root=$(cd "$(dirname "$0")/.." && pwd -P)
work=$(mktemp -d)
work=$(cd "$work" && pwd -P)
app="org.example.codepush.check$(date +%s)${native_version//./}"
cd "$work"
fixture_pid=''
fixture_port=''
probe_dir=''
sim=''
release() {
  if [[ $platform == android ]]; then
    adb -e uninstall "$app" >/dev/null 2>&1 || true
    if [[ -n $probe_dir ]]; then adb -e shell rm -r "$probe_dir" >/dev/null 2>&1 || true; fi
    if [[ -n $fixture_port ]]; then adb -e reverse --remove "tcp:$fixture_port" >/dev/null 2>&1 || true; fi
  elif [[ -n $sim ]]; then xcrun simctl uninstall "$sim" "$app" >/dev/null 2>&1 || true; fi
  if [[ -n $fixture_pid ]]; then kill "$fixture_pid" 2>/dev/null || true; fi
  rm -rf "$work"
}
trap release EXIT
archive=$(cd "$root" && npm pack --silent --ignore-scripts --pack-destination "$work")
npm init -y >/dev/null
mkdir legacy
legacy_archive=$(npm pack --silent --ignore-scripts --pack-destination legacy @utsource/capacitor-codepush@9.0.5)
native_package="./$archive"
if [[ $native_version == legacy ]]; then native_package="./legacy/$legacy_archive"; fi
npm install --no-audit --no-fund --ignore-scripts "$native_package" @capacitor/core@9 @capacitor/cli@9 "@capacitor/$platform@9" @capacitor/device@9 @capacitor/dialog@9 @capacitor/filesystem@9 >/dev/null
facade=node_modules/@utsource/capacitor-codepush/dist/esm/index.js
if [[ $native_version != legacy ]]; then
  # The legacy facade still needs its own management SDK to build the fixture.
  npm install --prefix "$work/legacy" --legacy-peer-deps --no-audit --no-fund --ignore-scripts "$work/legacy/$legacy_archive" >/dev/null
  facade="legacy/$facade"
fi
node "$root/test/prepare-simulator.cjs" "$work/www" "$work/$facade" "$native_version"
npx cap init CodePushCheck "$app" --web-dir www >/dev/null
npx cap add "$platform" >/dev/null
if [[ $platform == android ]]; then
  if [[ $native_version == current ]]; then
    mkdir -p android/app/src/main/java/com/microsoft/capacitor
    cp "$root/test/NativeRecoveryProbe.java" android/app/src/main/java/com/microsoft/capacitor/
  fi
  (cd android && ./gradlew --console=plain :app:assembleDebug)
  adb -e install android/app/build/outputs/apk/debug/app-debug.apk >/dev/null
  node "$root/test/range-fixture.cjs" 0 > "$work/port" &
  fixture_pid=$!
  for i in {1..50}; do [[ -s $work/port ]] && break; sleep .1; done
  fixture_port=$(cat "$work/port")
  adb -e reverse "tcp:$fixture_port" "tcp:$fixture_port" >/dev/null
  probe_dir="/data/local/tmp/$app"
  adb -e shell mkdir "$probe_dir"
  apk=$(adb -e shell pm path "$app" | tr -d '\r' | sed -n '1s/^package://p')
  if [[ $native_version == current ]]; then
    adb -e shell "CLASSPATH=$apk app_process / com.microsoft.capacitor.NativeRecoveryProbe $probe_dir http://127.0.0.1:$fixture_port"
  fi
  launch() { adb -e shell am start -n "$app/.MainActivity" >/dev/null; }
  stop() { adb -e shell am force-stop "$app"; }
  state() { adb -e shell run-as "$app" cat files/simulator-state 2>/dev/null | tr -d '\r'; }
else
  sim=${SIMULATOR_UDID:-$(xcrun simctl list devices booted -j | node -pe 'Object.values(JSON.parse(require("fs").readFileSync(0)).devices).flat().find(d=>d.name.startsWith("iPhone"))?.udid || ""')}
  [[ -n $sim ]] || { echo "Boot an iPhone simulator first"; exit 1; }
  xcodebuild -quiet -project "$work/ios/App/App.xcodeproj" -scheme App -configuration Debug -destination "id=$sim" -derivedDataPath "$work/build" CODE_SIGNING_ALLOWED=NO build
  xcrun simctl install "$sim" "$work/build/Build/Products/Debug-iphonesimulator/App.app"
  data=$(xcrun simctl get_app_container "$sim" "$app" data)
  launch() { xcrun simctl launch "$sim" "$app" >/dev/null; }
  stop() { xcrun simctl terminate "$sim" "$app"; }
  state() { cat "$data/Documents/simulator-state" 2>/dev/null; }
fi
phases=(PENDING UNCONFIRMED MISSING ACKED PASS)
if [[ $native_version == legacy ]]; then phases=(PASS); fi
for expected in "${phases[@]}"; do
  launch
  for i in {1..90}; do
    actual=$(state || true)
    case "$actual" in FAIL*) echo "$actual"; exit 1;; esac
    [[ $actual == "$expected" ]] && break
    sleep 1
  done
  [[ $actual == "$expected" ]] || { echo "Timed out at $expected"; exit 1; }
  echo "$platform $actual"
  stop
done
