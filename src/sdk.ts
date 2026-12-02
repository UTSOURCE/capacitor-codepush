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
    private static readonly sendingDownloads = new Set<string>();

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

    public static async queueDownloadReport(pkg: IPackage): Promise<void> {
        const key = Sdk.downloadReportPrefix + JSON.stringify([pkg.deploymentKey, pkg.label]);
        // Persist before the immediate install can replace this WebView.
        try {
            window.localStorage.setItem(key, "1");
        } catch {
            Sdk.reportStatusDownload(pkg, pkg.deploymentKey);
            return;
        }
        // Finish the first attempt before the caller can replace this WebView.
        // Otherwise an acknowledged report can be replayed during the reload.
        await Sdk.sendPendingDownload(key, pkg.deploymentKey, pkg.label);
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
                if (Array.isArray(receipt) && receipt.length === 2 &&
                    receipt.every(value => typeof value === "string" && value.length > 0)) {
                    Sdk.sendPendingDownload(key, receipt[0], receipt[1]);
                }
            } catch {
                // A malformed receipt must not prevent other reports from being sent.
            }
        }
    }

    private static async sendPendingDownload(key: string, deploymentKey: string, label: string): Promise<void> {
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
            await new Promise<void>((resolve, reject) => {
                manager.reportStatusDownload(report, error => error ? reject(error) : resolve());
            });
            window.localStorage.removeItem(key);
        } catch {
            // The next application-ready notification retries the pending receipt.
        } finally {
            Sdk.sendingDownloads.delete(key);
        }
    }
}
