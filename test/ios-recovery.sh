#!/usr/bin/env bash
set -eu
root=$(cd "$(dirname "$0")/.." && pwd)
serial=$(xcrun simctl list devices booted -j | node -e '
let s="";process.stdin.on("data",x=>s+=x).on("end",()=>{const d=Object.values(JSON.parse(s).devices).flat().find(x=>x.name.startsWith("iPhone")&&x.state==="Booted");if(!d)process.exit(1);console.log(d.udid)})') || { echo "Start an iPhone simulator in Xcode first."; exit 1; }
work=$(mktemp -d)
cd "$work"
node "$root/test/range-fixture.cjs" 0 > "$work/port" &
fixture=$!
app="org.example.codepushprobe.p$(date +%s)"
trap 'kill "$fixture" 2>/dev/null || true; xcrun simctl uninstall "$serial" "$app" >/dev/null 2>&1 || true' EXIT
archive=$(cd "$root" && npm pack --silent --ignore-scripts --pack-destination "$work")
npm init -y >/dev/null
npm install --ignore-scripts "./$archive" @capacitor/core@9 @capacitor/ios@9 @capacitor/cli@9 @capacitor/device@9 @capacitor/dialog@9 @capacitor/filesystem@9
mkdir www
sed "s/FIXTURE_PORT/$(cat "$work/port")/g" "$root/test/ios-recovery.html" > www/index.html
npx cap init RecoveryProbe "$app" --web-dir www
npx cap add ios
plist=ios/App/App/Info.plist
/usr/libexec/PlistBuddy -c 'Add :NSAppTransportSecurity dict' "$plist" 2>/dev/null || true
/usr/libexec/PlistBuddy -c 'Add :NSAppTransportSecurity:NSAllowsLocalNetworking bool true' "$plist" ||
  /usr/libexec/PlistBuddy -c 'Set :NSAppTransportSecurity:NSAllowsLocalNetworking true' "$plist"
xcodebuild -quiet -project ios/App/App.xcodeproj -scheme App -configuration Debug -destination "id=$serial" -derivedDataPath "$work/build" CODE_SIGNING_ALLOWED=NO build
xcrun simctl install "$serial" "$work/build/Build/Products/Debug-iphonesimulator/App.app"
container=$(xcrun simctl get_app_container "$serial" "$app" data)
for expected in PENDING UNCONFIRMED PASS; do
  xcrun simctl launch "$serial" "$app" >/dev/null
  result=''
  for ((i=0;i<120;i++)); do
    result=$(cat "$container/Documents/probe-result" 2>/dev/null || true)
    case "$result" in FAIL*) echo "$result"; exit 1 ;; esac
    [ "$result" != "$expected" ] || break
    sleep 1
  done
  if [ "$result" != "$expected" ]; then echo "Timed out waiting for $expected (last state: $result)"; exit 1; fi
  xcrun simctl terminate "$serial" "$app"
done
echo "PASS iOS range resume, full-response fallback, pending activation and unconfirmed cold-start rollback"
