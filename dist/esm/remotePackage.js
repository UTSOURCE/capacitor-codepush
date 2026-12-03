import { CodePushUtil } from "./codePushUtil";
import { LocalPackage } from "./localPackage";
import { NativeAppInfo } from "./nativeAppInfo";
import { Package } from "./package";
import { Sdk } from "./sdk";
import { Directory, Filesystem } from "@capacitor/filesystem";
import { CodePush as NativeCodePush } from "./nativeCodePushPlugin";
/**
 * Defines a remote package, which represents an update package available for download.
 */
export class RemotePackage extends Package {
    /**
     * Downloads the package update from the CodePush service.
     *
     * @param downloadProgress Optional callback invoked during the download process. It is called several times with one DownloadProgress parameter.
     */
    async download(downloadProgress) {
        if (this.activeDownload)
            throw new Error("This update is already downloading.");
        const id = CodePushUtil.createOperationId();
        const controller = new AbortController();
        const result = this.downloadPackage(id, controller.signal, downloadProgress);
        this.activeDownload = { id, controller, result };
        try {
            return await result;
        }
        finally {
            this.activeDownload = undefined;
        }
    }
    async downloadPackage(id, signal, downloadProgress) {
        CodePushUtil.logMessage("Downloading update");
        if (!this.downloadUrl) {
            throw new Error("The remote package does not contain a download URL.");
        }
        const abortReason = () => signal.reason || new DOMException("Download cancelled.", "AbortError");
        const throwIfAborted = () => { if (signal.aborted)
            throw abortReason(); };
        let progressHandle;
        let fullPath;
        try {
            if (downloadProgress) {
                progressHandle = await NativeCodePush.addListener("codePushDownloadProgress", (progress) => {
                    if (progress.id !== id || signal.aborted)
                        return;
                    try {
                        downloadProgress({ totalBytes: progress.totalBytes, receivedBytes: progress.receivedBytes });
                    }
                    catch (_) { /* consumer callback must not break the download */ }
                });
            }
            const MAX_ATTEMPTS = 3;
            for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
                throwIfAborted();
                try {
                    const result = await NativeCodePush.downloadUpdate({ id, url: this.downloadUrl, progress: !!downloadProgress });
                    fullPath = result.value;
                    break;
                }
                catch (e) {
                    throwIfAborted();
                    CodePushUtil.logMessage(`Download attempt ${attempt}/${MAX_ATTEMPTS} failed: ` + ((e && e.message) || String(e)));
                    if (attempt === MAX_ATTEMPTS)
                        throw e;
                    await new Promise((resolve, reject) => {
                        const abort = () => { clearTimeout(timer); reject(abortReason()); };
                        const timer = setTimeout(() => {
                            signal.removeEventListener("abort", abort);
                            resolve();
                        }, attempt * 500);
                        signal.addEventListener("abort", abort, { once: true });
                    });
                }
            }
            throwIfAborted();
            const installFailed = await NativeAppInfo.isFailedUpdate(this.packageHash);
            throwIfAborted();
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
            CodePushUtil.logMessage("Package download succeeded.");
            localPackage.downloadId = id;
            await new Promise((resolve, reject) => {
                const abort = () => reject(abortReason());
                signal.addEventListener("abort", abort, { once: true });
                Sdk.queueDownloadReport(localPackage, id).then(resolve, reject).then(() => signal.removeEventListener("abort", abort));
            });
            throwIfAborted();
            return localPackage;
        }
        catch (error) {
            if (fullPath) {
                await Filesystem.deleteFile({ directory: Directory.Cache, path: "codepush/" + id + ".zip" }).catch(() => { });
            }
            throwIfAborted();
            throw new Error("An error occurred while downloading the package. " + CodePushUtil.getErrorMessage(error));
        }
        finally {
            if (progressHandle) {
                try {
                    await progressHandle.remove();
                }
                catch (_) { /* ignore */ }
            }
        }
    }
    /**
     * Aborts the current download session, previously started with download().
     */
    async abortDownload() {
        const active = this.activeDownload;
        if (!active)
            return;
        active.controller.abort();
        const finished = active.result.catch(() => { });
        await NativeCodePush.cancelDownload({ id: active.id, url: this.downloadUrl });
        await finished;
    }
}
//# sourceMappingURL=remotePackage.js.map