import { CodePushUtil } from "./codePushUtil";
import { LocalPackage } from "./localPackage";
import { NativeAppInfo } from "./nativeAppInfo";
import { Package } from "./package";
import { Sdk } from "./sdk";
import { Directory, Filesystem } from "@capacitor/filesystem";
import { FileUtil } from "./fileUtil";
/**
 * Defines a remote package, which represents an update package available for download.
 */
export class RemotePackage extends Package {
    constructor() {
        super(...arguments);
        this.isDownloading = false;
    }
    /**
     * Downloads the package update from the CodePush service.
     * TODO: implement download progress
     *
     * @param downloadProgress Optional callback invoked during the download process. It is called several times with one DownloadProgress parameter.
     */
    async download(downloadProgress) {
        CodePushUtil.logMessage("Downloading update");
        if (!this.downloadUrl) {
            CodePushUtil.throwError(new Error("The remote package does not contain a download URL."));
        }
        this.isDownloading = true;
        const file = LocalPackage.DownloadDir + "/" + LocalPackage.PackageUpdateFileName;
        const fullPath = await FileUtil.getUri(Directory.Data, file);
        let progressHandle;
        try {
            // create directory if not exists
            if (!(await FileUtil.directoryExists(Directory.Data, LocalPackage.DownloadDir))) {
                await Filesystem.mkdir({
                    path: LocalPackage.DownloadDir,
                    directory: Directory.Data,
                    recursive: true,
                });
            }
            // 原生层流式下载到磁盘：整包不再一次性读进 JS 内存（旧实现用 blob 会把
            // ~10MB 包全部载入 WebView 内存，低端机有 OOM 风险），同时绕开 CORS。
            // progress 事件由原生按 chunk 上报（Android/iOS 100ms 节流）。
            if (downloadProgress) {
                progressHandle = await Filesystem.addListener("progress", (p) => {
                    if (p.url !== this.downloadUrl)
                        return;
                    try {
                        downloadProgress({ totalBytes: p.contentLength, receivedBytes: p.bytes });
                    }
                    catch (_) { /* consumer callback must not break the download */ }
                });
            }
            const MAX_ATTEMPTS = 3;
            let lastError;
            for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
                try {
                    // 每次重试前删除残留的半截文件，避免续写到损坏包
                    if (await FileUtil.fileExists(Directory.Data, file)) {
                        await Filesystem.deleteFile({ directory: Directory.Data, path: file });
                    }
                    await Filesystem.downloadFile({
                        url: this.downloadUrl,
                        path: file,
                        directory: Directory.Data,
                        recursive: true,
                        progress: !!downloadProgress,
                    });
                    lastError = undefined;
                    break;
                }
                catch (e) {
                    lastError = e;
                    CodePushUtil.logMessage(`Download attempt ${attempt}/${MAX_ATTEMPTS} failed: ` + ((e && e.message) || String(e)));
                    if (attempt < MAX_ATTEMPTS) {
                        await new Promise((resolve) => setTimeout(resolve, attempt * 500));
                    }
                }
            }
            if (lastError) {
                throw lastError;
            }
        }
        catch (e) {
            // 修复旧代码的运算符优先级 bug：
            //   "..." + (e && e.message) ? e.message : ""   -> 恒为 truthy，永远取前者
            const message = (e && e.message) || String(e || "unknown error");
            CodePushUtil.throwError(new Error("An error occured while downloading the package. " + message));
        }
        finally {
            if (progressHandle) {
                try {
                    await progressHandle.remove();
                }
                catch (_) { /* ignore */ }
            }
            this.isDownloading = false;
        }
        const installFailed = await NativeAppInfo.isFailedUpdate(this.packageHash);
        const localPackage = new LocalPackage();
        localPackage.deploymentKey = this.deploymentKey;
        localPackage.description = this.description;
        localPackage.label = this.label;
        localPackage.appVersion = this.appVersion;
        localPackage.isMandatory = this.isMandatory;
        localPackage.packageHash = this.packageHash;
        localPackage.isFirstRun = false;
        localPackage.failedInstall = installFailed;
        localPackage.localPath = fullPath;
        CodePushUtil.logMessage("Package download success: " + JSON.stringify(localPackage));
        Sdk.reportStatusDownload(localPackage, localPackage.deploymentKey);
        return localPackage;
    }
    /**
     * Aborts the current download session, previously started with download().
     */
    async abortDownload() {
        // TODO: implement download abort
        return new Promise((resolve) => {
            this.isDownloading = false;
            resolve();
        });
    }
}
//# sourceMappingURL=remotePackage.js.map