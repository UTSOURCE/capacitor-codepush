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
    static async queueDownloadReport(pkg) {
        const key = Sdk.downloadReportPrefix + JSON.stringify([pkg.deploymentKey, pkg.label]);
        // Persist before the immediate install can replace this WebView.
        try {
            window.localStorage.setItem(key, "1");
        }
        catch (_a) {
            Sdk.reportStatusDownload(pkg, pkg.deploymentKey);
            return;
        }
        // Finish the first attempt before the caller can replace this WebView.
        // Otherwise an acknowledged report can be replayed during the reload.
        await Sdk.sendPendingDownload(key, pkg.deploymentKey, pkg.label);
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
                if (Array.isArray(receipt) && receipt.length === 2 &&
                    receipt.every(value => typeof value === "string" && value.length > 0)) {
                    Sdk.sendPendingDownload(key, receipt[0], receipt[1]);
                }
            }
            catch (_b) {
                // A malformed receipt must not prevent other reports from being sent.
            }
        }
    }
    static async sendPendingDownload(key, deploymentKey, label) {
        if (Sdk.sendingDownloads.has(key)) {
            return;
        }
        Sdk.sendingDownloads.add(key);
        try {
            const manager = await Sdk.getAcquisitionManager(deploymentKey, "application/json");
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
            window.localStorage.removeItem(key);
        }
        catch (_a) {
            // The next application-ready notification retries the pending receipt.
        }
        finally {
            Sdk.sendingDownloads.delete(key);
        }
    }
}
Sdk.downloadReportPrefix = "codepush.pendingDownload.";
Sdk.sendingDownloads = new Set();
//# sourceMappingURL=sdk.js.map