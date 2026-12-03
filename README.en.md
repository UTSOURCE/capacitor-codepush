# Capacitor CodePush

[简体中文](./README.zh-CN.md) · English

`@utsource/capacitor-codepush` delivers HTML, CSS, JavaScript, and asset updates to Capacitor apps on Android and iOS through a self-hosted CodePush server. Changes to native plugins, permissions, or native configuration require a new native build.

The plugin supports Capacitor 8.x and 9.x and is available from the public npm registry.

## Installation

From the root of an existing Capacitor project, choose the command that matches the major version of `@capacitor/core`. Install Device, Dialog, and Filesystem as dependencies of the host app so Capacitor can register their native implementations.

**Capacitor 9.x**

```sh
npm install @utsource/capacitor-codepush@9 @capacitor/device@9 @capacitor/dialog@9 @capacitor/filesystem@9
```

**Capacitor 8.x**

```sh
npm install @utsource/capacitor-codepush@cap8 @capacitor/device@8 @capacitor/dialog@8 @capacitor/filesystem@8
```

To migrate from the old Git dependency, run `npm uninstall cap-codepush` first, install the matching package above, and update your imports to `@utsource/capacitor-codepush`. Older projects can use the original package: `cap-codepush@7` for Capacitor 7, `@3` for Capacitor 6, `@2` for Capacitor 5, and `@1` for Capacitor 4.

## Connect to the update server

If your project already has a CodePush server and registered apps, reuse them. For a new project, register Android and iOS as separate apps. Replace the example server URL and app names with your own.

```sh
npm install -g @shm-open/code-push-cli
code-push login https://codepush.example.com
code-push app add myapp-android android cordova
code-push app add myapp-ios ios cordova
```

Obtain the deployment key for each app's `Staging` deployment. Merge the following `CodePush` entry into the existing `plugins` section of `capacitor.config.ts`. This example reads the values from the build environment. Set the variables for the platforms you build before running `npx cap sync`.

```ts
plugins: {
  CodePush: {
    SERVER_URL: 'https://codepush.example.com',
    ANDROID_DEPLOY_KEY: process.env['CODEPUSH_ANDROID_DEPLOY_KEY'],
    IOS_DEPLOY_KEY: process.env['CODEPUSH_IOS_DEPLOY_KEY'],
  },
},
```

Run `npx cap sync android` or `npx cap sync ios`, then build and install the native app. For a Production build, use the configuration for that platform's Production deployment.

## Check for updates on startup

Call `checkForUpdates()` once initialization is complete and the first screen is usable. In Ionic, wait for `Platform.ready()` and any essential startup work. Handle promise rejections in the caller to report network or service errors.

```ts
import { Capacitor } from '@capacitor/core';
import { codePush, InstallMode } from '@utsource/capacitor-codepush';

export async function checkForUpdates(): Promise<void> {
  if (!Capacitor.isNativePlatform()) return;

  await codePush.sync({
    updateDialog: false,
    installMode: InstallMode.ON_NEXT_RESTART,
    mandatoryInstallMode: InstallMode.IMMEDIATE,
  });
}
```

`sync()` calls `notifyApplicationReady()` to confirm that the current update started successfully. An update left unconfirmed on its first launch can roll back on the next launch. With the settings above, an ordinary update takes effect on the next restart and a mandatory update reloads the app immediately after installation. If you also check when the app resumes, reuse the same entry point and avoid overlapping `sync()` calls.

## Release to Staging

Install a native build configured for Staging on your device, then change and build the web content. The commands below use the default Capacitor platform directories. For a custom layout, pass the synced directory that **directly contains `index.html`**. Replace `1.0.0` with the installed native version: Android's `versionName` or iOS's `CFBundleShortVersionString`.

**Android**

```sh
npm run build
npx cap sync android
code-push release myapp-android android/app/src/main/assets/public 1.0.0 -d Staging
```

**iOS**

```sh
npm run build
npx cap sync ios
code-push release myapp-ios ios/App/App/public 1.0.0 -d Staging
```

Launch the app on the matching platform and wait for sync to finish. With the ordinary update policy above, close and relaunch it to verify the changed screen and startup confirmation. Run `code-push deployment history myapp-android Staging` to inspect that deployment's release history.

## References

- [CodePush server](https://github.com/lisong/code-push-server)
- [Companion CLI](https://github.com/shm-open/code-push-cli)
- [Original plugin documentation](./ORIGINAL_README.md)
