# Plugin development

Use Node 24 or newer and the SDKs required by Capacitor 9.

```sh
npm install
npm run build:plugin
npm test
bash test/ios-manifest-hash.sh
```

With one Android emulator or an iPhone simulator running, execute
`bash test/run-simulator.sh android` or `bash test/run-simulator.sh ios`.
Set `SIMULATOR_UDID` to choose a particular booted iPhone. Each run installs an
isolated app from the packed plugin and removes it after the checks finish.
Commit rebuilt `dist/` alongside the source changes. The release workflow checks
the tag and waits for both verification jobs before publishing.
