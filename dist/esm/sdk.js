import { AcquisitionManager } from "code-push/script/acquisition-sdk";
import { HttpRequester } from "./httpRequester";
import { NativeAppInfo } from "./nativeAppInfo";
import { Device } from "@capacitor/device";
/**
 * Interacts with the CodePush Acquisition SDK.
 */
export class Sdk {
    /**
     * Reads the CodePush configuration and creates an AcquisitionManager instance using it.
     */
    static async getAcquisitionManager(userDeploymentKey, contentType) {
        const resolveManager = () => {
            if (userDeploymentKey !== Sdk.DefaultConfiguration.deploymentKey || contentType) {
                var customConfiguration = {
                    deploymentKey: userDeploymentKey || Sdk.DefaultConfiguration.deploymentKey,
                    serverUrl: Sdk.DefaultConfiguration.serverUrl,
                    ignoreAppVersion: Sdk.DefaultConfiguration.ignoreAppVersion,
                    appVersion: Sdk.DefaultConfiguration.appVersion,
                    clientUniqueId: Sdk.DefaultConfiguration.clientUniqueId
                };
                var requester = new HttpRequester(contentType);
                var customAcquisitionManager = new AcquisitionManager(requester, customConfiguration);
                return Promise.resolve(customAcquisitionManager);
            }
            else if (Sdk.DefaultConfiguration.deploymentKey) {
                return Promise.resolve(Sdk.DefaultAcquisitionManager);
            }
            else {
                return Promise.reject(new Error("No deployment key provided, please provide a default one in your config.xml or specify one in the call to checkForUpdate() or sync()."));
            }
        };
        if (Sdk.DefaultAcquisitionManager) {
            return resolveManager();
        }
        else {
            let serverUrl = null;
            try {
                serverUrl = await NativeAppInfo.getServerURL();
            }
            catch (e) {
                throw new Error("Could not get the CodePush configuration. Please check your config.xml file.");
            }
            let appVersion = null;
            try {
                appVersion = await NativeAppInfo.getApplicationVersion();
            }
            catch (e) {
                throw new Error("Could not get the app version. Please check your config.xml file.");
            }
            let deploymentKey = null;
            try {
                deploymentKey = await NativeAppInfo.getDeploymentKey();
            }
            catch (e) { }
            const device = await Device.getId();
            Sdk.DefaultConfiguration = {
                deploymentKey,
                serverUrl,
                ignoreAppVersion: false,
                appVersion,
                clientUniqueId: device.identifier
            };
            if (deploymentKey) {
                Sdk.DefaultAcquisitionManager = new AcquisitionManager(new HttpRequester(), Sdk.DefaultConfiguration);
            }
            return resolveManager();
        }
    }
    /**
     * Reports the deployment status to the CodePush server.
     */
    static async reportStatusDeploy(pkg, status, currentDeploymentKey, previousLabelOrAppVersion, previousDeploymentKey, callback) {
        try {
            const acquisitionManager = await Sdk.getAcquisitionManager(currentDeploymentKey, "application/json");
            acquisitionManager.reportStatusDeploy(pkg, status, previousLabelOrAppVersion, previousDeploymentKey, callback);
        }
        catch (e) {
            callback && callback(e);
        }
    }
    /**
     * Reports the download status to the CodePush server.
     */
    static async reportStatusDownload(pkg, deploymentKey, callback) {
        try {
            const acquisitionManager = await Sdk.getAcquisitionManager(deploymentKey, "application/json");
            acquisitionManager.reportStatusDownload(pkg, callback);
        }
        catch (e) {
            callback && callback(new Error("An error occured while reporting the download status. " + e));
        }
    }
    static async queueDownloadReport(pkg, downloadId) {
        var _a;
        const server = (_a = Sdk.DefaultConfiguration) === null || _a === void 0 ? void 0 : _a.serverUrl;
        const keyed = downloadId && server && HttpRequester.supportsDownloadReceipts(server);
        const parts = keyed ? [pkg.deploymentKey, pkg.label, downloadId] : [pkg.deploymentKey, pkg.label];
        const key = Sdk.downloadReportPrefix + JSON.stringify(parts);
        try {
            window.localStorage.setItem(key, keyed ? server : "1");
        }
        catch (_b) {
            Sdk.reportStatusDownload(pkg, pkg.deploymentKey);
            return;
        }
        const delivery = Sdk.sendPendingDownload(key, pkg.deploymentKey, pkg.label, keyed ? downloadId : undefined, server);
        if (!keyed)
            return delivery;
        // Once persisted, the same ID can be retried even if install replaces this WebView.
        await new Promise(resolve => {
            const timer = setTimeout(resolve, 1000);
            delivery.then(() => { clearTimeout(timer); resolve(); });
        });
    }
    static retryDownloadReports() {
        let keys;
        try {
            keys = Object.keys(window.localStorage);
        }
        catch (_a) {
            // Storage may be unavailable. Download reporting must never block startup.
            return;
        }
        for (const key of keys) {
            if (!key.startsWith(Sdk.downloadReportPrefix))
                continue;
            try {
                const receipt = JSON.parse(key.slice(Sdk.downloadReportPrefix.length));
                if (!Array.isArray(receipt) || !receipt.every(value => typeof value === "string" && value.length > 0))
                    continue;
                if (receipt.length === 2) {
                    void Sdk.sendPendingDownload(key, receipt[0], receipt[1]);
                }
                else if (receipt.length === 3 && /^[0-9a-f]{32}$/.test(receipt[2])) {
                    void Sdk.sendPendingDownload(key, receipt[0], receipt[1], receipt[2], window.localStorage.getItem(key));
                }
            }
            catch (_b) {
                // A malformed receipt must not prevent other reports from being sent.
            }
        }
    }
    static sendPendingDownload(key, deploymentKey, label, receiptId, server) {
        const pending = Sdk.sendingDownloads.get(key);
        if (pending)
            return pending;
        const delivery = Sdk.deliverDownload(deploymentKey, label, receiptId, server)
            .then(() => window.localStorage.removeItem(key))
            .catch(() => { })
            .then(() => { Sdk.sendingDownloads.delete(key); });
        Sdk.sendingDownloads.set(key, delivery);
        return delivery;
    }
    static async deliverDownload(deploymentKey, label, receiptId, server) {
        const manager = await Sdk.getAcquisitionManager(deploymentKey, "application/json");
        if (receiptId) {
            const config = Sdk.DefaultConfiguration;
            if (config.serverUrl !== server)
                throw new Error("Download receipt belongs to another server.");
            return HttpRequester.sendDownloadReceipt(config, deploymentKey, label, receiptId);
        }
        // The acquisition SDK reads only label from the package for a download report.
        const report = {
            label,
            deploymentKey,
            appVersion: Sdk.DefaultConfiguration.appVersion,
            description: "",
            packageSize: 0,
            packageHash: "",
            isMandatory: false
        };
        await new Promise((resolve, reject) => {
            manager.reportStatusDownload(report, error => error ? reject(error) : resolve());
        });
    }
}
Sdk.downloadReportPrefix = "codepush.pendingDownload.";
Sdk.sendingDownloads = new Map();
//# sourceMappingURL=sdk.js.map