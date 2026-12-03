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
The default run loads the published 9.0.5 JavaScript facade in an updated
document. Append `legacy` to run the current JavaScript with the published
9.0.5 native plugin and verify full-package negotiation and confirmation.
Commit rebuilt `dist/` alongside the source changes. The release workflow checks
the tag and waits for both verification jobs before publishing.
