#!/usr/bin/env bash
set -eu
root=$(cd "$(dirname "$0")/.." && pwd)
work=$(mktemp -d)
cd "$work"
# Trust the local fixture only inside a disposable simulator.
read -r runtime type < <(xcrun simctl list devices available -j | node -e '
const entries=Object.entries(JSON.parse(require("fs").readFileSync(0)).devices);
for(const [runtime,list] of entries.reverse()){const d=list.find(d=>d.name.startsWith("iPhone")&&d.deviceTypeIdentifier);if(d){console.log(runtime,d.deviceTypeIdentifier);break}}')
serial=$(xcrun simctl create "CodePush-TLS-$$" "$type" "$runtime")
fixture=''
cleanup() {
  if [[ -n $fixture ]]; then kill "$fixture" 2>/dev/null || true; fi
  xcrun simctl shutdown "$serial" >/dev/null 2>&1 || true
  xcrun simctl delete "$serial" >/dev/null
  rm -rf "$work"
}
trap cleanup EXIT
openssl req -x509 -newkey rsa:2048 -nodes -days 1 -subj /CN=CodePush-QA-Root \
  -keyout ca.key -out ca.crt >/dev/null 2>&1
openssl req -newkey rsa:2048 -nodes -subj /CN=localhost -keyout tls.key -out tls.csr >/dev/null 2>&1
printf '%s\n' 'subjectAltName=DNS:localhost,IP:127.0.0.1' 'extendedKeyUsage=serverAuth' 'basicConstraints=CA:FALSE' > extensions
openssl x509 -req -in tls.csr -CA ca.crt -CAkey ca.key -CAcreateserial -days 1 -sha256 -extfile extensions -out tls.crt >/dev/null 2>&1
xcrun simctl boot "$serial"
xcrun simctl bootstatus "$serial" -b >/dev/null
xcrun simctl keychain "$serial" add-root-cert ca.crt
node "$root/test/range-fixture.cjs" 0 tls.key tls.crt > "$work/port" &
fixture=$!
app="org.example.codepushprobe.p$(date +%s)"

archive=$(cd "$root" && npm pack --silent --ignore-scripts --pack-destination "$work")
npm init -y >/dev/null
npm install --ignore-scripts "./$archive" @capacitor/core@9 @capacitor/ios@9 @capacitor/cli@9 @capacitor/device@9 @capacitor/dialog@9 @capacitor/filesystem@9
mkdir www
sed "s/FIXTURE_PORT/$(cat "$work/port")/g" "$root/test/ios-recovery.html" > www/index.html
npx cap init RecoveryProbe "$app" --web-dir www
npx cap add ios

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
