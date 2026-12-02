# Capacitor CodePush 热更新插件

简体中文 · [English](./README.en.md)

`@utsource/capacitor-codepush` 让 Android 和 iOS 上的 Capacitor 应用从自建 CodePush 服务获取 HTML、CSS、JavaScript 和静态资源更新。修改原生插件、权限或原生配置后，需要重新构建并分发原生应用。

支持 Capacitor 8.x 和 9.x。插件通过公共 npm 仓库发布。

## 安装

在已有的 Capacitor 项目根目录中，按 `@capacitor/core` 主版本选择下面一条命令。Device、Dialog 和 Filesystem 是插件使用的原生依赖，需随宿主应用一起安装。

**Capacitor 9.x**

```sh
npm install @utsource/capacitor-codepush@9 @capacitor/device@9 @capacitor/dialog@9 @capacitor/filesystem@9
```

**Capacitor 8.x**

```sh
npm install @utsource/capacitor-codepush@cap8 @capacitor/device@8 @capacitor/dialog@8 @capacitor/filesystem@8
```

从旧 Git 依赖迁移时，先运行 `npm uninstall cap-codepush`，再执行对应的安装命令，并把业务代码的导入路径改为 `@utsource/capacitor-codepush`。旧项目仍可使用原包：Capacitor 7 对应 `cap-codepush@7`，6 对应 `@3`，5 对应 `@2`，4 对应 `@1`。

## 连接更新服务

已有 CodePush 服务和应用的项目可直接使用现有配置。首次接入时，先在服务端为 Android 和 iOS 各创建一个应用。下面是兼容 CLI 的示例，请替换服务地址和应用名。

```sh
npm install -g @shm-open/code-push-cli
code-push login https://codepush.example.com
code-push app add myapp-android android cordova
code-push app add myapp-ios ios cordova
```

从各平台应用的 `Staging` 部署取得对应的 deployment key。把下面的 `CodePush` 配置合入 `capacitor.config.ts` 的 `plugins`，保留已有插件。示例从构建环境读取两个平台的值；请在运行 `npx cap sync` 前设置所需的环境变量。

```ts
plugins: {
  CodePush: {
    SERVER_URL: 'https://codepush.example.com',
    ANDROID_DEPLOY_KEY: process.env['CODEPUSH_ANDROID_DEPLOY_KEY'],
    IOS_DEPLOY_KEY: process.env['CODEPUSH_IOS_DEPLOY_KEY'],
  },
},
```

配置完成后运行 `npx cap sync android` 或 `npx cap sync ios`，再构建并安装原生应用。切换到 Production 时，使用该平台 Production 部署对应的配置。

## 在应用启动时检查更新

在应用完成初始化、首屏已可使用后调用一次 `checkForUpdates()`。Ionic 应用可以在 `Platform.ready()` 和必要的启动逻辑完成后调用。请在调用处处理 Promise 的拒绝，以便报告网络或服务错误。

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

`sync()` 会调用 `notifyApplicationReady()` 确认当前更新已正常启动。如果新包首次启动时没有确认，下次启动可回滚。示例中的普通更新在下次重启生效，强制更新安装后立即重载。需要在后台恢复时再次检查的应用，应复用同一入口，避免同时调用多次 `sync()`。

## 发布到 Staging

先在设备上安装已配置 Staging 的原生包，再修改 Web 内容并构建。以下示例使用默认 Capacitor 平台目录；项目自定义路径时，请选择同步后**直接包含 `index.html`** 的资源目录。`1.0.0` 是示例原生版本，Android 对应 `versionName`，iOS 对应 `CFBundleShortVersionString`。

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

在对应平台启动应用，等待同步完成。按上面的普通更新策略，关闭并重新启动应用，检查页面变更以及启动确认。可以使用 `code-push deployment history myapp-android Staging` 查看该部署的发布记录。

## 参考

- [CodePush 服务端](https://github.com/lisong/code-push-server)
- [配套 CLI](https://github.com/shm-open/code-push-cli)
- [原插件文档](./ORIGINAL_README.md)
