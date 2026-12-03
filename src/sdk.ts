import { AcquisitionManager, Configuration } from "code-push/script/acquisition-sdk";
import { Callback } from "./callbackUtil";
import { HttpRequester } from "./httpRequester";
import { NativeAppInfo } from "./nativeAppInfo";
import { IPackage } from "./package";
import { Device } from "@capacitor/device";

/**
 * Interacts with the CodePush Acquisition SDK.
 */
export class Sdk {

    private static DefaultAcquisitionManager: AcquisitionManager;
    private static DefaultConfiguration: Configuration;
    private static readonly downloadReportPrefix = "codepush.pendingDownload.";
    private static readonly sendingDownloads = new Map<string, Promise<void>>();

    /**
     * Reads the CodePush configuration and creates an AcquisitionManager instance using it.
     */
    public static async getAcquisitionManager(userDeploymentKey?: string, contentType?: string): Promise<AcquisitionManager> {
        const resolveManager = (): Promise<AcquisitionManager> => {
            if (userDeploymentKey !== Sdk.DefaultConfiguration.deploymentKey || contentType) {
                var customConfiguration: Configuration = {
                    deploymentKey: userDeploymentKey || Sdk.DefaultConfiguration.deploymentKey,
                    serverUrl: Sdk.DefaultConfiguration.serverUrl,
                    ignoreAppVersion: Sdk.DefaultConfiguration.ignoreAppVersion,
                    appVersion: Sdk.DefaultConfiguration.appVersion,
                    clientUniqueId: Sdk.DefaultConfiguration.clientUniqueId
                };
                var requester = new HttpRequester(contentType);
                var customAcquisitionManager: AcquisitionManager = new AcquisitionManager(requester, customConfiguration);
                return Promise.resolve(customAcquisitionManager);
            } else if (Sdk.DefaultConfiguration.deploymentKey) {
                return Promise.resolve(Sdk.DefaultAcquisitionManager);
            } else {
                return Promise.reject(new Error("No deployment key provided, please provide a default one in your config.xml or specify one in the call to checkForUpdate() or sync()."));
            }
        };

        if (Sdk.DefaultAcquisitionManager) {
            return resolveManager();
        } else {
            let serverUrl = null;
            try {
                serverUrl = await NativeAppInfo.getServerURL();
            } catch (e) {
                throw new Error("Could not get the CodePush configuration. Please check your config.xml file.");
            }

            let appVersion = null;
            try {
                appVersion = await NativeAppInfo.getApplicationVersion();
            } catch (e) {
                throw new Error("Could not get the app version. Please check your config.xml file.");
            }

            let deploymentKey = null;
            try {
                deploymentKey = await NativeAppInfo.getDeploymentKey();
            } catch (e) { }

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
    public static async reportStatusDeploy(pkg?: IPackage, status?: string, currentDeploymentKey?: string, previousLabelOrAppVersion?: string, previousDeploymentKey?: string, callback?: Callback<void>) {
        try {
            const acquisitionManager = await Sdk.getAcquisitionManager(currentDeploymentKey, "application/json");
            acquisitionManager.reportStatusDeploy(pkg, status, previousLabelOrAppVersion, previousDeploymentKey, callback);
        } catch (e) {
            callback && callback(e);
        }
    }

    /**
     * Reports the download status to the CodePush server.
     */
    public static async reportStatusDownload(pkg: IPackage, deploymentKey?: string, callback?: Callback<void>) {
        try {
            const acquisitionManager = await Sdk.getAcquisitionManager(deploymentKey, "application/json");
            acquisitionManager.reportStatusDownload(pkg, callback);
        } catch (e) {
            callback && callback(new Error("An error occured while reporting the download status. " + e));
        }
    }

    public static async queueDownloadReport(pkg: IPackage, downloadId?: string): Promise<void> {
        const server = Sdk.DefaultConfiguration?.serverUrl;
        const keyed = downloadId && server && HttpRequester.supportsDownloadReceipts(server);
        const parts = keyed ? [pkg.deploymentKey, pkg.label, downloadId] : [pkg.deploymentKey, pkg.label];
        const key = Sdk.downloadReportPrefix + JSON.stringify(parts);
        try {
            window.localStorage.setItem(key, keyed ? server : "1");
        } catch {
            Sdk.reportStatusDownload(pkg, pkg.deploymentKey);
            return;
        }
        const delivery = Sdk.sendPendingDownload(key, pkg.deploymentKey, pkg.label, keyed ? downloadId : undefined, server);
        if (!keyed) return delivery;
        // Once persisted, the same ID can be retried even if install replaces this WebView.
        await new Promise<void>(resolve => {
            const timer = setTimeout(resolve, 1000);
            delivery.then(() => { clearTimeout(timer); resolve(); });
        });
    }

    public static retryDownloadReports(): void {
        let keys: string[];
        try {
            keys = Object.keys(window.localStorage);
        } catch {
            // Storage may be unavailable. Download reporting must never block startup.
            return;
        }
        for (const key of keys) {
            if (!key.startsWith(Sdk.downloadReportPrefix)) continue;
            try {
                const receipt: unknown = JSON.parse(key.slice(Sdk.downloadReportPrefix.length));
                if (!Array.isArray(receipt) || !receipt.every(value => typeof value === "string" && value.length > 0)) continue;
                if (receipt.length === 2) {
                    void Sdk.sendPendingDownload(key, receipt[0], receipt[1]);
                } else if (receipt.length === 3 && /^[0-9a-f]{32}$/.test(receipt[2])) {
                    void Sdk.sendPendingDownload(key, receipt[0], receipt[1], receipt[2], window.localStorage.getItem(key));
                }
            } catch {
                // A malformed receipt must not prevent other reports from being sent.
            }
        }
    }

    private static sendPendingDownload(key: string, deploymentKey: string, label: string, receiptId?: string, server?: string): Promise<void> {
        const pending = Sdk.sendingDownloads.get(key);
        if (pending) return pending;
        const delivery = Sdk.deliverDownload(deploymentKey, label, receiptId, server)
            .then(() => window.localStorage.removeItem(key))
            .catch(() => { /* Retry on the next application-ready notification. */ })
            .then(() => { Sdk.sendingDownloads.delete(key); });
        Sdk.sendingDownloads.set(key, delivery);
        return delivery;
    }

    private static async deliverDownload(deploymentKey: string, label: string, receiptId?: string, server?: string): Promise<void> {
        const manager = await Sdk.getAcquisitionManager(deploymentKey, "application/json");
        if (receiptId) {
            const config = Sdk.DefaultConfiguration;
            if (config.serverUrl !== server) throw new Error("Download receipt belongs to another server.");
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
        await new Promise<void>((resolve, reject) => {
            manager.reportStatusDownload(report, error => error ? reject(error) : resolve());
        });
    }
}
