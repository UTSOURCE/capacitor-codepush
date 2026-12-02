var capacitorPlugin = (function (exports, acquisitionSdk, filesystem, core, device, dialog) {
    'use strict';

    /**
     * Callback / error / logging utilities.
     */
    class CodePushUtil {
        static createOperationId() {
            const bytes = crypto.getRandomValues(new Uint8Array(16));
            return Array.from(bytes, byte => byte.toString(16).padStart(2, "0")).join("");
        }
        /**
         * Performs a copy of all members of fromParameter to toParameter, with the condition that they are unassigned or null in toParameter.
         */
        static copyUnassignedMembers(fromParameter, toParameter) {
            for (let key in fromParameter) {
                if (toParameter[key] === undefined || toParameter[key] === null) {
                    toParameter[key] = fromParameter[key];
                }
            }
        }
        /**
         * Given two Cordova style callbacks for success and error, this function returns a node.js
         * style callback where the error is the first parameter and the result the second.
         */
        static getNodeStyleCallbackFor(successCallback, errorCallback) {
            return (error, result) => {
                if (error) {
                    errorCallback && errorCallback(error);
                }
                else {
                    successCallback && successCallback(result);
                }
            };
        }
        /**
         * Gets the message of an error, if any. Otherwise it returns the empty string.
         */
        static getErrorMessage(e) {
            return e && e.message || e && e.toString() || "";
        }
        /**
         * Logs a message using the CodePush tag.
         */
        static logMessage(msg) {
            console.log(CodePushUtil.TAG + " " + msg);
        }
        /**
         * Logs an error message using the CodePush tag.
         */
        static logError(message, error) {
            const errorMessage = `${message || ""} ${CodePushUtil.getErrorMessage(error)}`;
            const stackTrace = error && error.stack ? `. StackTrace: ${error.stack}` : "";
            console.error(`${CodePushUtil.TAG} ${errorMessage}${stackTrace}`);
        }
    }
    /**
     * Tag used for logging to the console.
     */
    CodePushUtil.TAG = "[CodePush]";
    /**
     * Logs the error to the console and then forwards it to the provided ErrorCallback, if any.
     * TODO: remove me
     */
    CodePushUtil.invokeErrorCallback = (error, errorCallback) => {
        CodePushUtil.logError(null, error);
        errorCallback && errorCallback(error);
    };
    /**
     * Logs the error to the console and then throws the error.
     */
    CodePushUtil.throwError = (error) => {
        CodePushUtil.logError(null, error);
        throw error;
    };

    /**
     * Defines the available install modes for updates.
     */
    exports.InstallMode = void 0;
    (function (InstallMode) {
        /**
         * The update will be applied to the running application immediately. The application will be reloaded with the new content immediately.
         */
        InstallMode[InstallMode["IMMEDIATE"] = 0] = "IMMEDIATE";
        /**
         * The update is downloaded but not installed immediately. The new content will be available the next time the application is started.
         */
        InstallMode[InstallMode["ON_NEXT_RESTART"] = 1] = "ON_NEXT_RESTART";
        /**
         * The udpate is downloaded but not installed immediately. The new content will be available the next time the application is resumed or restarted, whichever event happends first.
         */
        InstallMode[InstallMode["ON_NEXT_RESUME"] = 2] = "ON_NEXT_RESUME";
    })(exports.InstallMode || (exports.InstallMode = {}));

    // Type definitions for Apache Cordova CodePush plugin.
    const CodePush$1 = /*#__PURE__*/ core.registerPlugin("CodePush");

    /**
     * File utilities for CodePush.
     */
    class FileUtil {
        static async getDataEntryType(path) {
            var _a;
            const result = await CodePush$1.getDataEntryType({ path });
            return (_a = result.value) !== null && _a !== void 0 ? _a : null;
        }
        static async directoryExists(directory, path) {
            if (directory === filesystem.Directory.Data) {
                return (await FileUtil.getDataEntryType(path)) === "directory";
            }
            try {
                const statResult = await filesystem.Filesystem.stat({ directory, path });
                // directory for Android, NSFileTypeDirectory for iOS
                // @ts-ignore
                return statResult.type === "directory" || statResult.type === "NSFileTypeDirectory";
            }
            catch (error) {
                return false;
            }
        }
        static writeStringToDataFile(content, path, createIfNotExists, callback) {
            FileUtil.writeStringToFile(content, filesystem.Directory.Data, path, createIfNotExists, callback);
        }
        static async fileExists(directory, path) {
            if (directory === filesystem.Directory.Data) {
                return (await FileUtil.getDataEntryType(path)) === "file";
            }
            try {
                const statResult = await filesystem.Filesystem.stat({ directory, path });
                // file for Android, NSFileTypeRegular for iOS
                // @ts-ignore
                return statResult.type === "file" || statResult.type === "NSFileTypeRegular";
            }
            catch (error) {
                return false;
            }
        }
        /**
         * Makes sure the given directory exists and is empty.
         */
        static async cleanDataDirectory(path) {
            if (await FileUtil.dataDirectoryExists(path)) {
                await FileUtil.deleteDataDirectory(path);
            }
            await filesystem.Filesystem.mkdir({ directory: filesystem.Directory.Data, path, recursive: true });
            const appDir = await filesystem.Filesystem.getUri({ directory: filesystem.Directory.Data, path });
            return appDir.uri;
        }
        static async getUri(fsDir, path) {
            const result = await filesystem.Filesystem.getUri({ directory: fsDir, path });
            return result.uri;
        }
        static getDataUri(path) {
            return FileUtil.getUri(filesystem.Directory.Data, path);
        }
        static dataDirectoryExists(path) {
            return FileUtil.directoryExists(filesystem.Directory.Data, path);
        }
        static async copyDirectoryEntriesTo(sourceDir, destinationDir, ignoreList = []) {
            /*
                Native-side exception occurs while trying to copy “.DS_Store” and “__MACOSX” entries generated by macOS, so just skip them
            */
            if (ignoreList.indexOf(".DS_Store") === -1) {
                ignoreList.push(".DS_Store");
            }
            if (ignoreList.indexOf("__MACOSX") === -1) {
                ignoreList.push("__MACOSX");
            }
            // @capacitor/filesystem plugin throw error when destination directory already exists.
            if (await FileUtil.directoryExists(destinationDir.directory, destinationDir.path)) {
                const { files } = await filesystem.Filesystem.readdir(sourceDir);
                for (let i = 0; i < files.length; i++) {
                    const entry = files[i];
                    const file = typeof entry === "string" ? entry : entry.name;
                    if (ignoreList.includes(file))
                        continue;
                    const sourcePath = sourceDir.path + "/" + file;
                    const destPath = destinationDir.path + "/" + file;
                    const source = Object.assign(Object.assign({}, sourceDir), { path: sourcePath });
                    const destination = Object.assign(Object.assign({}, destinationDir), { path: destPath });
                    if (await FileUtil.directoryExists(source.directory, source.path)) { // is directory
                        await FileUtil.copyDirectoryEntriesTo(source, destination);
                    }
                    else { // is file
                        if (await FileUtil.fileExists(destination.directory, destination.path)) {
                            await filesystem.Filesystem.deleteFile({ directory: destination.directory, path: destination.path });
                        }
                        await FileUtil.copy(source, destination);
                    }
                }
            }
            else {
                await FileUtil.copy(sourceDir, destinationDir);
            }
        }
        static async copy(source, destination) {
            await filesystem.Filesystem.copy({ directory: source.directory, from: source.path, to: destination.path, toDirectory: destination.directory });
        }
        /**
         * Recursively deletes the contents of a directory.
         */
        static async deleteDataDirectory(path) {
            await filesystem.Filesystem.rmdir({ directory: filesystem.Directory.Data, path, recursive: true }).then(() => null);
        }
        /**
         * Writes a string to a file.
         */
        static async writeStringToFile(data, directory, path, createIfNotExists, callback) {
            try {
                await filesystem.Filesystem.writeFile({ directory, path, data, encoding: filesystem.Encoding.UTF8 });
                callback(null, null);
            }
            catch (error) {
                callback(new Error("Could write the current package information file. Error code: " + error.code), null);
            }
        }
        static async readFile(directory, path) {
            const result = await filesystem.Filesystem.readFile({ directory, path, encoding: filesystem.Encoding.UTF8 });
            return result.data;
        }
        static readDataFile(path) {
            return FileUtil.readFile(filesystem.Directory.Data, path);
        }
    }

    /**
     * Provides information about the native app.
     */
    class NativeAppInfo {
        /**
         * Gets the application build timestamp.
         */
        static async getApplicationBuildTime() {
            try {
                const result = await CodePush$1.getNativeBuildTime();
                return result.value;
            }
            catch (e) {
                throw new Error("Could not get application timestamp.");
            }
        }
        /**
         * Gets the application version.
         */
        static async getApplicationVersion() {
            try {
                const result = await CodePush$1.getAppVersion();
                return result.value;
            }
            catch (e) {
                throw new Error("Could not get application version.");
            }
        }
        /**
         * Gets a hash of the `public` folder contents compiled in the app store binary.
         */
        static async getBinaryHash() {
            try {
                const result = await CodePush$1.getBinaryHash();
                return result.value;
            }
            catch (e) {
                throw new Error("Could not get binary hash.");
            }
        }
        /**
         * Gets the server URL from config.xml by calling into the native platform.
         */
        static async getServerURL() {
            const { value } = await CodePush$1.getServerURL();
            if (new URL(value).protocol !== "https:")
                throw new Error("CodePush requires an HTTPS server.");
            return value;
        }
        /**
         * Gets the deployment key from config.xml by calling into the native platform.
         */
        static async getDeploymentKey() {
            try {
                const result = await CodePush$1.getDeploymentKey();
                return result.value;
            }
            catch (e) {
                throw new Error("Deployment key not found.");
            }
        }
        /**
         * Checks if a package update was previously attempted but failed for a given package hash.
         * Every reverted update is stored such that the application developer has the option to ignore
         * updates that previously failed. This way, an infinite update loop can be prevented in case of a bad update package.
         */
        static async isFailedUpdate(packageHash) {
            try {
                const result = await CodePush$1.isFailedUpdate({ packageHash });
                return result.value;
            }
            catch (e) {
                /* In case of an error, return false. */
                return false;
            }
        }
        /**
         * Checks if this is the first application run of a package after it has been applied.
         * The didUpdateCallback callback can be used for migrating data from the old app version to the new one.
         *
         * @param packageHash The hash value of the package.
         * @returns Whether it is the first run after an update.
         */
        static async isFirstRun(packageHash) {
            try {
                const result = await CodePush$1.isFirstRun({ packageHash });
                return result.value;
            }
            catch (e) {
                /* In case of an error, return false. */
                return false;
            }
        }
        /**
         * Checks with the native side if there is a pending update.
         */
        static async isPendingUpdate() {
            try {
                const result = await CodePush$1.isPendingUpdate();
                return result.value;
            }
            catch (e) {
                /* In case of an error, return false. */
                return false;
            }
        }
    }

    /**
     * Base class for CodePush packages.
     */
    class Package {
    }

    /**
     * XMLHttpRequest-based implementation of Http.Requester.
     */
    class HttpRequester {
        constructor(contentType) {
            this.contentType = contentType;
        }
        request(verb, url, callbackOrRequestBody, callback) {
            var requestBody;
            var requestCallback = callback;
            // request(verb, url, callback)
            if (!requestCallback && typeof callbackOrRequestBody === "function") {
                requestCallback = callbackOrRequestBody;
            }
            // request(verb, url, requestBody, callback)
            if (typeof callbackOrRequestBody === "string") {
                requestBody = callbackOrRequestBody;
            }
            if (typeof requestBody === "string") {
                try {
                    requestBody = JSON.parse(requestBody); // if it is stringify JSON string, parse
                }
                catch (e) {
                    // do nothing
                }
            }
            var methodName = this.getHttpMethodName(verb);
            if (methodName === null) {
                requestCallback && requestCallback(new Error("Method Not Allowed"), null);
                return;
            }
            try {
                if (new URL(url).protocol !== "https:")
                    throw new Error();
            }
            catch (_a) {
                requestCallback === null || requestCallback === void 0 ? void 0 : requestCallback(new Error("CodePush requires an HTTPS URL."), null);
                return;
            }
            const headers = {
                "X-CodePush-Plugin-Name": "cordova-plugin-code-push",
                "X-CodePush-Plugin-Version": "1.11.13",
                "X-CodePush-SDK-Version": "3.1.5"
            };
            if (this.contentType) {
                headers["Content-Type"] = this.contentType;
            }
            const options = {
                method: methodName,
                url,
                disableRedirects: true,
                headers,
                // Without explicit timeouts a stalled connection never settles the
                // promise below, which would leave the whole sync hanging forever.
                connectTimeout: 15000,
                readTimeout: 60000
            };
            if (methodName === "GET") {
                options.params = requestBody;
            }
            else {
                options.data = requestBody;
            }
            core.CapacitorHttp.request(options)
                .then((nativeRes) => {
                if (typeof nativeRes.data === "object")
                    nativeRes.data = JSON.stringify(nativeRes.data);
                var response = { statusCode: nativeRes.status, body: nativeRes.data };
                requestCallback && requestCallback(null, response);
            })
                .catch((err) => {
                // Previously missing: a rejected request (offline, DNS failure,
                // timeout) left requestCallback uncalled, so the caller's promise
                // never settled and CodePush.SyncInProgress stayed true forever,
                // silently disabling all later syncs until the app restarted.
                requestCallback && requestCallback(err instanceof Error ? err : new Error(String(err)), null);
            });
        }
        /**
         * Gets the HTTP method name as a string.
         * The reason for which this is needed is because the Http.Verb enum corresponds to integer values from native runtime.
         */
        getHttpMethodName(verb) {
            switch (verb) {
                case 0 /* Http.Verb.GET */:
                    return "GET";
                case 4 /* Http.Verb.DELETE */:
                    return "DELETE";
                case 1 /* Http.Verb.HEAD */:
                    return "HEAD";
                case 8 /* Http.Verb.PATCH */:
                    return "PATCH";
                case 2 /* Http.Verb.POST */:
                    return "POST";
                case 3 /* Http.Verb.PUT */:
                    return "PUT";
                case 5 /* Http.Verb.TRACE */:
                case 6 /* Http.Verb.OPTIONS */:
                case 7 /* Http.Verb.CONNECT */:
                default:
                    return null;
            }
        }
    }

    /**
     * Interacts with the CodePush Acquisition SDK.
     */
    class Sdk {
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
                    var customAcquisitionManager = new acquisitionSdk.AcquisitionManager(requester, customConfiguration);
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
                const device$1 = await device.Device.getId();
                Sdk.DefaultConfiguration = {
                    deploymentKey,
                    serverUrl,
                    ignoreAppVersion: false,
                    appVersion,
                    clientUniqueId: device$1.identifier
                };
                if (deploymentKey) {
                    Sdk.DefaultAcquisitionManager = new acquisitionSdk.AcquisitionManager(new HttpRequester(), Sdk.DefaultConfiguration);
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

    /**
     * Defines a local package.
     *
     * !! THIS TYPE IS READ FROM NATIVE CODE AS WELL. ANY CHANGES TO THIS INTERFACE NEEDS TO BE UPDATED IN NATIVE CODE !!
     */
    class LocalPackage extends Package {
        /**
         * Applies this package to the application. The application will be reloaded with this package and on every application launch this package will be loaded.
         * On the first run after the update, the application will wait for a codePush.notifyApplicationReady() call. Once this call is made, the install operation is considered a success.
         * Otherwise, the install operation will be marked as failed, and the application is reverted to its previous version on the next run.
         *
         * @param installOptions Optional parameter used for customizing the installation behavior.
         */
        async install(installOptions) {
            if (LocalPackage.installing)
                throw new Error("A CodePush installation is already in progress.");
            LocalPackage.installing = true;
            let candidate;
            const archive = this.downloadId;
            try {
                CodePushUtil.logMessage("Installing update");
                const options = Object.assign({}, installOptions);
                CodePushUtil.copyUnassignedMembers(LocalPackage.getDefaultInstallOptions(), options);
                const unzipDir = await FileUtil.cleanDataDirectory(LocalPackage.DownloadUnzipDir);
                try {
                    await CodePush$1.unzip({ zipFile: this.localPath, targetDirectory: unzipDir });
                }
                catch (error) {
                    throw new Error("Could not unzip package: " + CodePushUtil.getErrorMessage(error));
                }
                candidate = LocalPackage.VersionsDir + "/" + CodePushUtil.createOperationId();
                const deploymentResult = await LocalPackage.handleDeployment(candidate);
                await this.verifyPackage(deploymentResult);
                const startLocation = deploymentResult.deployDir;
                await CodePush$1.preInstall({ startLocation });
                const packageMetadata = await this.createPackageMetadata(startLocation);
                const installMode = this.isMandatory ? options.mandatoryInstallMode : options.installMode;
                await CodePush$1.install({
                    startLocation,
                    installMode,
                    minimumBackgroundDuration: options.minimumBackgroundDuration,
                    packageMetadata: JSON.stringify(packageMetadata),
                    downloadId: archive,
                });
                this.downloadId = undefined;
                this.localPath = startLocation;
                CodePushUtil.logMessage("Install succeeded.");
                return installMode;
            }
            catch (error) {
                if (candidate)
                    await FileUtil.deleteDataDirectory(candidate).catch(() => { });
                if (archive) {
                    await filesystem.Filesystem.deleteFile({ directory: filesystem.Directory.Cache, path: "codepush/" + archive + ".zip" }).catch(() => { });
                    this.downloadId = undefined;
                }
                Sdk.reportStatusDeploy(this, acquisitionSdk.AcquisitionStatus.DeploymentFailed, this.deploymentKey);
                throw error;
            }
            finally {
                LocalPackage.installing = false;
            }
        }
        verifyPackage(deploymentResult) {
            return new Promise((resolve, reject) => {
                var deployDir = deploymentResult.deployDir;
                var verificationFail = (error) => {
                    reject(error);
                };
                var verify = (isSignatureVerificationEnabled, isSignatureAppearedInBundle, publicKey, signature) => {
                    if (isSignatureVerificationEnabled) {
                        if (isSignatureAppearedInBundle) {
                            this.verifyHash(deployDir, this.packageHash, verificationFail, () => {
                                this.verifySignature(deployDir, this.packageHash, publicKey, signature, verificationFail, resolve);
                            });
                        }
                        else {
                            var errorMessage = "Error! Public key was provided but there is no JWT signature within app bundle to verify. " +
                                "Possible reasons, why that might happen: \n" +
                                "1. You've been released CodePush bundle update using version of CodePush CLI that is not support code signing.\n" +
                                "2. You've been released CodePush bundle update without providing --privateKeyPath option.";
                            reject(new Error(errorMessage));
                        }
                    }
                    else {
                        if (isSignatureAppearedInBundle) {
                            CodePushUtil.logMessage("Warning! JWT signature exists in codepush update but code integrity check couldn't be performed because there is no public key configured. " +
                                "Please ensure that public key is properly configured within your application.");
                            // verifyHash
                            this.verifyHash(deployDir, this.packageHash, verificationFail, resolve);
                        }
                        else {
                            this.verifyHash(deployDir, this.packageHash, verificationFail, resolve);
                        }
                    }
                };
                if (deploymentResult.isDiffUpdate) {
                    CodePushUtil.logMessage("Applying diff update");
                }
                else {
                    CodePushUtil.logMessage("Applying full update");
                }
                var isSignatureVerificationEnabled, isSignatureAppearedInBundle;
                var publicKey;
                this.getPublicKey((error, publicKeyResult) => {
                    if (error) {
                        reject(new Error("Error reading public key. " + error));
                        return;
                    }
                    publicKey = publicKeyResult;
                    isSignatureVerificationEnabled = !!publicKey;
                    this.getSignatureFromUpdate(deploymentResult.deployDir, (error, signature) => {
                        if (error) {
                            reject(new Error("Error reading signature from update. " + error));
                            return;
                        }
                        isSignatureAppearedInBundle = !!signature;
                        verify(isSignatureVerificationEnabled, isSignatureAppearedInBundle, publicKey, signature);
                    });
                });
            });
        }
        getPublicKey(callback) {
            var success = (publicKey) => {
                callback(null, publicKey);
            };
            var fail = (error) => {
                callback(error, null);
            };
            CodePush$1.getPublicKey().then(result => success(result.value || null), fail);
        }
        async getSignatureFromUpdate(deployDir, callback) {
            const filePath = deployDir + "/public/.codepushrelease";
            if (!await FileUtil.fileExists(filesystem.Directory.Data, filePath)) {
                // signature absents in the bundle
                callback(null, null);
                return;
            }
            try {
                const signature = await FileUtil.readFile(filesystem.Directory.Data, filePath);
                callback(null, signature);
            }
            catch (error) {
                // error reading signature file from bundle
                callback(error, null);
            }
        }
        verifyHash(deployDir, newUpdateHash, errorCallback, successCallback) {
            var packageHashSuccess = (computedHash) => {
                if (computedHash !== newUpdateHash) {
                    errorCallback(new Error("The update contents failed the data integrity check."));
                    return;
                }
                CodePushUtil.logMessage("The update contents succeeded the data integrity check.");
                successCallback();
            };
            var packageHashFail = (error) => {
                errorCallback(new Error("Unable to compute hash for package: " + error));
            };
            CodePushUtil.logMessage("Verifying hash for folder path: " + deployDir);
            CodePush$1.getPackageHash({ path: deployDir }).then(result => packageHashSuccess(result.value), packageHashFail);
        }
        verifySignature(deployDir, newUpdateHash, publicKey, signature, errorCallback, successCallback) {
            var decodeSignatureSuccess = (contentHash) => {
                if (contentHash !== newUpdateHash) {
                    errorCallback(new Error("The update contents failed the code signing check."));
                    return;
                }
                CodePushUtil.logMessage("The update contents succeeded the code signing check.");
                successCallback();
            };
            var decodeSignatureFail = (error) => {
                errorCallback(new Error("Unable to verify signature for package: " + error));
            };
            CodePushUtil.logMessage("Verifying signature for folder path: " + deployDir);
            CodePush$1.decodeSignature({ publicKey, signature }).then(result => decodeSignatureSuccess(result.value), decodeSignatureFail);
        }
        static async handleDeployment(newPackageLocation) {
            const manifestFile = {
                directory: filesystem.Directory.Data,
                path: LocalPackage.DownloadUnzipDir + "/" + LocalPackage.DiffManifestFile
            };
            const isDiffUpdate = await FileUtil.fileExists(manifestFile.directory, manifestFile.path);
            if (!(await FileUtil.directoryExists(filesystem.Directory.Data, LocalPackage.VersionsDir))) {
                // If directory not exists, create recursive folder
                await filesystem.Filesystem.mkdir({
                    path: LocalPackage.VersionsDir,
                    directory: filesystem.Directory.Data,
                    recursive: true
                });
            }
            if (isDiffUpdate) {
                await LocalPackage.handleDiffDeployment(newPackageLocation, manifestFile);
            }
            else {
                await LocalPackage.handleCleanDeployment(newPackageLocation);
            }
            return { deployDir: newPackageLocation, isDiffUpdate };
        }
        async createPackageMetadata(startLocation) {
            const [nativeBuildTime, appVersion] = await Promise.all([
                NativeAppInfo.getApplicationBuildTime(),
                NativeAppInfo.getApplicationVersion(),
            ]);
            return {
                nativeBuildTime,
                localPath: startLocation,
                appVersion,
                deploymentKey: this.deploymentKey,
                description: this.description,
                isMandatory: this.isMandatory,
                packageSize: this.packageSize,
                label: this.label,
                packageHash: this.packageHash,
                isFirstRun: false,
                failedInstall: false,
                install: undefined
            };
        }
        static async handleCleanDeployment(newPackageLocation) {
            // no diff manifest
            const source = { directory: filesystem.Directory.Data, path: LocalPackage.DownloadUnzipDir };
            const target = { directory: filesystem.Directory.Data, path: newPackageLocation };
            // TODO: create destination directory if it doesn't exist
            return FileUtil.copyDirectoryEntriesTo(source, target);
        }
        static async handleDiffDeployment(candidate, manifest) {
            const parsed = JSON.parse(await FileUtil.readFile(manifest.directory, manifest.path));
            if (!Array.isArray(parsed === null || parsed === void 0 ? void 0 : parsed.deletedFiles) || !parsed.deletedFiles.every(file => typeof file === "string" && file.length > 0 && !/[\\:\u0000]/.test(file) &&
                file.split("/").every(segment => segment && segment !== "." && segment !== ".."))) {
                throw new Error("Invalid differential update manifest.");
            }
            await CodePush$1.mergeDiff({ candidate, deletedFiles: parsed.deletedFiles });
        }
        /**
        * Writes the given local package information to the current package information file.
        * @param packageInfoMetadata The object to serialize.
        * @param callback In case of an error, this function will be called with the error as the fist parameter.
        */
        static writeCurrentPackageInformation(packageInfoMetadata, callback) {
            var content = JSON.stringify(packageInfoMetadata);
            FileUtil.writeStringToDataFile(content, LocalPackage.RootDir + "/" + LocalPackage.PackageInfoFile, true, callback);
        }
        /**
         * Backs up the current package information to the old package information file.
         * This file is used for recovery in case of an update going wrong.
         * @param callback In case of an error, this function will be called with the error as the fist parameter.
         */
        static async backupPackageInformationFile() {
            const currentPackagePath = LocalPackage.RootDir + "/" + LocalPackage.PackageInfoFile;
            if (!(await FileUtil.fileExists(filesystem.Directory.Data, currentPackagePath))) {
                return;
            }
            const source = {
                directory: filesystem.Directory.Data,
                path: currentPackagePath
            };
            const destination = {
                directory: filesystem.Directory.Data,
                path: LocalPackage.RootDir + "/" + LocalPackage.OldPackageInfoFile
            };
            return FileUtil.copy(source, destination);
        }
        /**
         * Get the previous package information.
         *
         * @param packageSuccess Callback invoked with the old package information.
         * @param packageError Optional callback invoked in case of an error.
         */
        static getOldPackage(packageSuccess, packageError) {
            LocalPackage.getPackage(LocalPackage.OldPackageInfoFile, packageSuccess, packageError);
        }
        /**
         * Reads package information from a given file.
         *
         * @param packageFile The package file name.
         * @param packageSuccess Callback invoked with the package information.
         * @param packageError Optional callback invoked in case of an error.
         */
        static async getPackage(packageFile, packageSuccess, packageError) {
            var handleError = (e) => {
                packageError && packageError(new Error("Cannot read package information. " + CodePushUtil.getErrorMessage(e)));
            };
            try {
                const packagePath = LocalPackage.RootDir + "/" + packageFile;
                if (!(await FileUtil.fileExists(filesystem.Directory.Data, packagePath))) {
                    packageError &&
                        packageError(new Error("Package information file does not exist."));
                    return;
                }
                const content = await FileUtil.readDataFile(packagePath);
                const packageInfo = JSON.parse(content);
                LocalPackage.getLocalPackageFromMetadata(packageInfo).then(packageSuccess, packageError);
            }
            catch (e) {
                handleError(e);
            }
        }
        static async getLocalPackageFromMetadata(metadata) {
            if (!metadata) {
                throw new Error("Invalid package metadata.");
            }
            const installFailed = await NativeAppInfo.isFailedUpdate(metadata.packageHash);
            const isFirstRun = await NativeAppInfo.isFirstRun(metadata.packageHash);
            const localPackage = new LocalPackage();
            localPackage.appVersion = metadata.appVersion;
            localPackage.deploymentKey = metadata.deploymentKey;
            localPackage.description = metadata.description;
            localPackage.isMandatory = metadata.isMandatory;
            localPackage.failedInstall = installFailed;
            localPackage.isFirstRun = isFirstRun;
            localPackage.label = metadata.label;
            localPackage.localPath = metadata.localPath;
            localPackage.packageHash = metadata.packageHash;
            localPackage.packageSize = metadata.packageSize;
            return localPackage;
        }
        static getCurrentOrDefaultPackage() {
            return LocalPackage.getPackageInfoOrDefault(LocalPackage.PackageInfoFile);
        }
        static async getOldOrDefaultPackage() {
            return LocalPackage.getPackageInfoOrDefault(LocalPackage.OldPackageInfoFile);
        }
        static async getPackageInfoOrDefault(packageFile) {
            return new Promise((resolve, reject) => {
                const packageFailure = async () => {
                    /**
                     * For the default package we need the app version,
                     * and ideally the hash of the binary contents.
                     */
                    let appVersion;
                    try {
                        appVersion = await NativeAppInfo.getApplicationVersion();
                    }
                    catch (appVersionError) {
                        CodePushUtil.logError("Could not get application version." + appVersionError);
                        reject(appVersionError);
                        return;
                    }
                    const defaultPackage = new LocalPackage();
                    defaultPackage.appVersion = appVersion;
                    try {
                        defaultPackage.packageHash = await NativeAppInfo.getBinaryHash();
                    }
                    catch (binaryHashError) {
                        CodePushUtil.logError("Could not get binary hash." + binaryHashError);
                    }
                    resolve(defaultPackage);
                };
                LocalPackage.getPackage(packageFile, resolve, packageFailure);
            });
        }
        static getPackageInfoOrNull(packageFile, packageSuccess, packageError) {
            LocalPackage.getPackage(packageFile, packageSuccess, packageSuccess.bind(null, null));
        }
        /**
         * Returns the default options for the CodePush install operation.
         * If the options are not defined yet, the static DefaultInstallOptions member will be instantiated.
         */
        static getDefaultInstallOptions() {
            if (!LocalPackage.DefaultInstallOptions) {
                LocalPackage.DefaultInstallOptions = {
                    installMode: exports.InstallMode.ON_NEXT_RESTART,
                    minimumBackgroundDuration: 0,
                    mandatoryInstallMode: exports.InstallMode.IMMEDIATE
                };
            }
            return LocalPackage.DefaultInstallOptions;
        }
    }
    LocalPackage.RootDir = "codepush";
    LocalPackage.DownloadDir = LocalPackage.RootDir + "/download";
    LocalPackage.DownloadUnzipDir = LocalPackage.DownloadDir + "/unzipped";
    LocalPackage.DeployDir = LocalPackage.RootDir + "/deploy";
    LocalPackage.VersionsDir = LocalPackage.DeployDir + "/versions";
    LocalPackage.PackageUpdateFileName = "update.zip";
    LocalPackage.PackageInfoFile = "currentPackage.json";
    LocalPackage.OldPackageInfoFile = "oldPackage.json";
    LocalPackage.DiffManifestFile = "hotcodepush.json";
    LocalPackage.installing = false;

    /**
     * Defines a remote package, which represents an update package available for download.
     */
    class RemotePackage extends Package {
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
            let progressHandle;
            let fullPath;
            try {
                if (downloadProgress) {
                    progressHandle = await CodePush$1.addListener("codePushDownloadProgress", (progress) => {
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
                    signal.throwIfAborted();
                    try {
                        const result = await CodePush$1.downloadUpdate({ id, url: this.downloadUrl, progress: !!downloadProgress });
                        fullPath = result.value;
                        break;
                    }
                    catch (e) {
                        signal.throwIfAborted();
                        CodePushUtil.logMessage(`Download attempt ${attempt}/${MAX_ATTEMPTS} failed: ` + ((e && e.message) || String(e)));
                        if (attempt === MAX_ATTEMPTS)
                            throw e;
                        await new Promise((resolve, reject) => {
                            const abort = () => { clearTimeout(timer); reject(signal.reason); };
                            const timer = setTimeout(() => {
                                signal.removeEventListener("abort", abort);
                                resolve();
                            }, attempt * 500);
                            signal.addEventListener("abort", abort, { once: true });
                        });
                    }
                }
                signal.throwIfAborted();
                const installFailed = await NativeAppInfo.isFailedUpdate(this.packageHash);
                signal.throwIfAborted();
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
                    const abort = () => reject(signal.reason);
                    signal.addEventListener("abort", abort, { once: true });
                    Sdk.queueDownloadReport(localPackage).then(resolve, reject).then(() => signal.removeEventListener("abort", abort));
                });
                signal.throwIfAborted();
                return localPackage;
            }
            catch (error) {
                if (fullPath) {
                    await filesystem.Filesystem.deleteFile({ directory: filesystem.Directory.Cache, path: "codepush/" + id + ".zip" }).catch(() => { });
                }
                signal.throwIfAborted();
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
            await CodePush$1.cancelDownload({ id: active.id, url: this.downloadUrl });
            await finished;
        }
    }

    /**
     * Defines the possible result and intermediate statuses of the window.codePush.sync operation.
     * The result statuses are final, mutually exclusive statuses of the sync operation. The operation will end with only one of the possible result statuses.
     * The intermediate statuses are not final, one or more of them can happen before sync ends, based on the options you use and user interaction.
     *
     * NOTE: Adding new statuses or changing old statuses requires an update to CodePush.sync(), which must know which callbacks are results and which are not!
     *       Also, don't forget to change the TestMessage module in ServerUtils!
     *       AND THE codePush.d.ts (typings) file!!!
     */
    exports.SyncStatus = void 0;
    (function (SyncStatus) {
        /**
         * Result status - the application is up to date.
         */
        SyncStatus[SyncStatus["UP_TO_DATE"] = 0] = "UP_TO_DATE";
        /**
         * Result status - the native plugin accepted the update and will activate it according to the install mode.
         */
        SyncStatus[SyncStatus["UPDATE_INSTALLED"] = 1] = "UPDATE_INSTALLED";
        /**
         * Result status - an optional update is available, but the user declined to install it. The update was not downloaded.
         */
        SyncStatus[SyncStatus["UPDATE_IGNORED"] = 2] = "UPDATE_IGNORED";
        /**
         * Result status - an error happened during the sync operation. This might be an error while communicating with the server, downloading or unziping the update.
         * The console logs should contain more information about what happened. No update has been applied in this case.
         */
        SyncStatus[SyncStatus["ERROR"] = 3] = "ERROR";
        /**
         * Result status - there is an ongoing sync in progress, so this attempt to sync has been aborted.
         */
        SyncStatus[SyncStatus["IN_PROGRESS"] = 4] = "IN_PROGRESS";
        /**
         * Intermediate status - the plugin is about to check for updates.
         */
        SyncStatus[SyncStatus["CHECKING_FOR_UPDATE"] = 5] = "CHECKING_FOR_UPDATE";
        /**
         * Intermediate status - a user dialog is about to be displayed. This status will be reported only if user interaction is enabled.
         */
        SyncStatus[SyncStatus["AWAITING_USER_ACTION"] = 6] = "AWAITING_USER_ACTION";
        /**
         * Intermediate status - the update packages is about to be downloaded.
         */
        SyncStatus[SyncStatus["DOWNLOADING_PACKAGE"] = 7] = "DOWNLOADING_PACKAGE";
        /**
         * Intermediate status - the update package is about to be installed.
         */
        SyncStatus[SyncStatus["INSTALLING_UPDATE"] = 8] = "INSTALLING_UPDATE";
    })(exports.SyncStatus || (exports.SyncStatus = {}));

    /**
     * This is the entry point to Cordova CodePush SDK.
     * It provides the following features to the app developer:
     * - polling the server for new versions of the app
     * - notifying the plugin that the application loaded successfully after an update
     * - getting information about the currently deployed package
     */
    class CodePush {
        /**
         * Notifies the plugin that the update operation succeeded and that the application is ready.
         * Calling this function is required on the first run after an update. On every subsequent application run, calling this function is a noop.
         * If using sync API, calling this function is not required since sync calls it internally.
         */
        notifyApplicationReady() {
            var _a, _b, _c;
            Sdk.retryDownloadReports();
            const entry = (_b = (_a = globalThis.performance) === null || _a === void 0 ? void 0 : _a.getEntriesByType) === null || _b === void 0 ? void 0 : _b.call(_a, "navigation")[0];
            const address = (entry === null || entry === void 0 ? void 0 : entry.name) || ((_c = globalThis.location) === null || _c === void 0 ? void 0 : _c.href);
            const navigation = address ? new URL(address).searchParams.get("codePushNavigation") : null;
            return CodePush$1.notifyApplicationReady({ navigation: navigation || undefined });
        }
        /**
         * Reloads the application. If there is a pending update package installed using ON_NEXT_RESTART or ON_NEXT_RESUME modes, the update
         * will be immediately visible to the user. Otherwise, calling this function will simply reload the current version of the application.
         */
        restartApplication() {
            return CodePush$1.restartApplication();
        }
        /**
         * Reports an application status back to the server.
         * !!! This function is called from the native side, please make changes accordingly. !!!
         */
        reportStatus(status, label, appVersion, deploymentKey, lastVersionLabelOrAppVersion, lastVersionDeploymentKey) {
            if (((!label && appVersion === lastVersionLabelOrAppVersion) || label === lastVersionLabelOrAppVersion)
                && deploymentKey === lastVersionDeploymentKey) {
                void CodePush$1.reportSucceeded({ statusReport: { status, label, appVersion, deploymentKey, lastVersionLabelOrAppVersion, lastVersionDeploymentKey } });
                // No-op since the new appVersion and label is exactly the same as the previous
                // (the app might have been updated via a direct or HockeyApp deployment).
                return;
            }
            var createPackageForReporting = (label, appVersion) => {
                return {
                    /* The SDK only reports the label and appVersion.
                       The rest of the properties are added for type safety. */
                    label, appVersion, deploymentKey,
                    description: null, isMandatory: false,
                    packageHash: null, packageSize: null,
                    failedInstall: false
                };
            };
            var reportDone = (error) => {
                var reportArgs = {
                    status,
                    label,
                    appVersion,
                    deploymentKey,
                    lastVersionLabelOrAppVersion,
                    lastVersionDeploymentKey
                };
                if (error) {
                    CodePushUtil.logError("Deployment status report failed.", error);
                    CodePush$1.reportFailed({ statusReport: reportArgs });
                }
                else {
                    CodePushUtil.logMessage("Deployment status reported.");
                    CodePush$1.reportSucceeded({ statusReport: reportArgs });
                }
            };
            switch (status) {
                case ReportStatus.STORE_VERSION:
                    Sdk.reportStatusDeploy(null, acquisitionSdk.AcquisitionStatus.DeploymentSucceeded, deploymentKey, lastVersionLabelOrAppVersion, lastVersionDeploymentKey, reportDone);
                    break;
                case ReportStatus.UPDATE_CONFIRMED:
                    Sdk.reportStatusDeploy(createPackageForReporting(label, appVersion), acquisitionSdk.AcquisitionStatus.DeploymentSucceeded, deploymentKey, lastVersionLabelOrAppVersion, lastVersionDeploymentKey, reportDone);
                    break;
                case ReportStatus.UPDATE_ROLLED_BACK:
                    Sdk.reportStatusDeploy(createPackageForReporting(label, appVersion), acquisitionSdk.AcquisitionStatus.DeploymentFailed, deploymentKey, lastVersionLabelOrAppVersion, lastVersionDeploymentKey, reportDone);
                    break;
            }
        }
        /**
         * Get the current package information.
         *
         * @returns The currently deployed package information.
         */
        async getCurrentPackage() {
            const pendingUpdate = await NativeAppInfo.isPendingUpdate();
            var packageInfoFile = pendingUpdate ? LocalPackage.OldPackageInfoFile : LocalPackage.PackageInfoFile;
            return new Promise((resolve, reject) => {
                LocalPackage.getPackageInfoOrNull(packageInfoFile, resolve, reject);
            });
        }
        /**
         * Gets the pending package information, if any. A pending package is one that has been installed but the application still runs the old code.
         * This happens only after a package has been installed using ON_NEXT_RESTART or ON_NEXT_RESUME mode, but the application was not restarted/resumed yet.
         */
        async getPendingPackage() {
            const pendingUpdate = await NativeAppInfo.isPendingUpdate();
            if (!pendingUpdate)
                return null;
            return new Promise((resolve, reject) => {
                LocalPackage.getPackageInfoOrNull(LocalPackage.PackageInfoFile, resolve, reject);
            });
        }
        /**
         * Checks with the CodePush server if an update package is available for download.
         *
         * @param querySuccess Callback invoked in case of a successful response from the server.
         *                     The callback takes one RemotePackage parameter. A non-null package is a valid update.
         *                     A null package means the application is up to date for the current native application version.
         * @param queryError Optional callback invoked in case of an error.
         * @param deploymentKey Optional deployment key that overrides the config.xml setting.
         */
        checkForUpdate(querySuccess, queryError, deploymentKey) {
            try {
                const callback = async (error, remotePackageOrUpdateNotification) => {
                    if (error) {
                        CodePushUtil.invokeErrorCallback(error, queryError);
                    }
                    else {
                        const appUpToDate = () => {
                            CodePushUtil.logMessage("App is up to date.");
                            querySuccess && querySuccess(null);
                        };
                        if (remotePackageOrUpdateNotification) {
                            if (remotePackageOrUpdateNotification.updateAppVersion) {
                                /* There is an update available for a different version. In the current version of the plugin, we treat that as no update. */
                                CodePushUtil.logMessage("An update is available, but it is targeting a newer binary version than you are currently running.");
                                appUpToDate();
                            }
                            else {
                                /* There is an update available for the current version. */
                                var remotePackage = remotePackageOrUpdateNotification;
                                let installFailed;
                                try {
                                    installFailed = await NativeAppInfo.isFailedUpdate(remotePackage.packageHash);
                                }
                                catch (error) {
                                    CodePushUtil.invokeErrorCallback(error, queryError);
                                    return;
                                }
                                var result = new RemotePackage();
                                result.appVersion = remotePackage.appVersion;
                                result.deploymentKey = deploymentKey; // server does not send back the deployment key
                                result.description = remotePackage.description;
                                result.downloadUrl = remotePackage.downloadUrl;
                                result.isMandatory = remotePackage.isMandatory;
                                result.label = remotePackage.label;
                                result.packageHash = remotePackage.packageHash;
                                result.packageSize = remotePackage.packageSize;
                                result.failedInstall = installFailed;
                                CodePushUtil.logMessage("An update is available.");
                                querySuccess && querySuccess(result);
                            }
                        }
                        else {
                            appUpToDate();
                        }
                    }
                };
                const queryUpdate = async () => {
                    try {
                        const acquisitionManager = await Sdk.getAcquisitionManager(deploymentKey);
                        const pendingUpdate = await NativeAppInfo.isPendingUpdate();
                        const localPackage = pendingUpdate
                            ? await LocalPackage.getOldOrDefaultPackage()
                            : await LocalPackage.getCurrentOrDefaultPackage();
                        try {
                            const currentBinaryVersion = await NativeAppInfo.getApplicationVersion();
                            localPackage.appVersion = currentBinaryVersion;
                        }
                        catch (e) {
                            /* Nothing to do */
                            /* TODO : Why ? */
                        }
                        CodePushUtil.logMessage("Checking for update.");
                        acquisitionManager.queryUpdateWithCurrentPackage(localPackage, callback);
                    }
                    catch (e) {
                        CodePushUtil.invokeErrorCallback(e, queryError);
                    }
                };
                if (deploymentKey) {
                    queryUpdate();
                }
                else {
                    NativeAppInfo.getDeploymentKey()
                        .then((defaultDeploymentKey) => {
                        deploymentKey = defaultDeploymentKey;
                        queryUpdate();
                    }, (deploymentKeyError) => {
                        CodePushUtil.invokeErrorCallback(deploymentKeyError, queryError);
                    });
                }
            }
            catch (e) {
                CodePushUtil.invokeErrorCallback(new Error("An error occurred while querying for updates." + CodePushUtil.getErrorMessage(e)), queryError);
            }
        }
        /**
         * Convenience method for installing updates in one method call.
         * This method is provided for simplicity, and its behavior can be replicated by using window.codePush.checkForUpdate(), RemotePackage's download() and LocalPackage's install() methods.
         * If another sync is already running, it yields SyncStatus.IN_PROGRESS.
         *
         * The algorithm of this method is the following:
         * - Checks for an update on the CodePush server.
         * - If an update is available
         *         - If the update is mandatory and the alertMessage is set in options, the user will be informed that the application will be updated to the latest version.
         *           The update package will then be downloaded and applied.
         *         - If the update is not mandatory and the confirmMessage is set in options, the user will be asked if they want to update to the latest version.
         *           If they decline, the syncCallback will be invoked with SyncStatus.UPDATE_IGNORED.
         *         - Otherwise, the update package will be downloaded and applied with no user interaction.
         * - If no update is available on the server, the syncCallback will be invoked with the SyncStatus.UP_TO_DATE.
         * - If an error occurs during checking for update, downloading or installing it, the syncCallback will be invoked with the SyncStatus.ERROR.
         *
         * @param syncOptions Optional SyncOptions parameter configuring the behavior of the sync operation.
         * @param downloadProgress Optional callback invoked during the download process. It is called several times with one DownloadProgress parameter.
         */
        async sync(syncOptions, downloadProgress) {
            if (CodePush.SyncInProgress) {
                CodePushUtil.logMessage("Sync already in progress.");
                return exports.SyncStatus.IN_PROGRESS;
            }
            const notify = (callback, value) => {
                const logFailure = (error) => CodePushUtil.logError("A sync callback failed.", error);
                try {
                    Promise.resolve(callback === null || callback === void 0 ? void 0 : callback(value)).catch(logFailure);
                }
                catch (error) {
                    logFailure(error);
                }
            };
            const statusChanged = (status) => notify(syncOptions === null || syncOptions === void 0 ? void 0 : syncOptions.onSyncStatusChanged, status);
            CodePush.SyncInProgress = true;
            try {
                const status = await this.syncInternal(statusChanged, syncOptions, downloadProgress);
                statusChanged(status);
                return status;
            }
            catch (error) {
                CodePushUtil.logError("An error occurred during sync.", error);
                statusChanged(exports.SyncStatus.ERROR);
                notify(syncOptions === null || syncOptions === void 0 ? void 0 : syncOptions.onSyncError, error);
                throw error;
            }
            finally {
                CodePush.SyncInProgress = false;
            }
        }
        /**
         * Convenience method for installing updates in one method call.
         * This method is provided for simplicity, and its behavior can be replicated by using window.codePush.checkForUpdate(), RemotePackage's download() and LocalPackage's install() methods.
         *
         * A helper function for the sync function. It does not check if another sync is ongoing.
         *
         * @param statusChanged Reports intermediate sync statuses.
         * @param syncOptions Optional SyncOptions parameter configuring the behavior of the sync operation.
         * @param downloadProgress Optional callback invoked during the download process. It is called several times with one DownloadProgress parameter.
         *
         */
        async syncInternal(statusChanged, syncOptions, downloadProgress) {
            /* No options were specified, use default */
            const defaultSyncOptions = this.getDefaultSyncOptions();
            if (syncOptions) {
                syncOptions = Object.assign({}, syncOptions);
                if (typeof syncOptions.updateDialog === "object" && syncOptions.updateDialog) {
                    syncOptions.updateDialog = Object.assign({}, syncOptions.updateDialog);
                }
            }
            if (!syncOptions) {
                syncOptions = defaultSyncOptions;
            }
            else {
                /* Some options were specified */
                /* Handle dialog options */
                const defaultDialogOptions = this.getDefaultUpdateDialogOptions();
                if (syncOptions.updateDialog) {
                    if (typeof syncOptions.updateDialog !== typeof ({})) {
                        /* updateDialog set to true condition, use default options */
                        syncOptions.updateDialog = defaultDialogOptions;
                    }
                    else {
                        /* some options were specified, merge with default */
                        CodePushUtil.copyUnassignedMembers(defaultDialogOptions, syncOptions.updateDialog);
                    }
                }
                /* Handle other options. Dialog options will not be overwritten. */
                CodePushUtil.copyUnassignedMembers(defaultSyncOptions, syncOptions);
            }
            await this.notifyApplicationReady();
            if (await NativeAppInfo.isPendingUpdate())
                return exports.SyncStatus.UPDATE_INSTALLED;
            statusChanged(exports.SyncStatus.CHECKING_FOR_UPDATE);
            const remotePackage = await new Promise((resolve, reject) => {
                this.checkForUpdate(resolve, reject, syncOptions.deploymentKey);
            });
            if (!remotePackage)
                return exports.SyncStatus.UP_TO_DATE;
            if (remotePackage.failedInstall && syncOptions.ignoreFailedUpdates) {
                CodePushUtil.logMessage("An update is available, but it is being ignored due to have been previously rolled back.");
                return exports.SyncStatus.UPDATE_IGNORED;
            }
            if (syncOptions.updateDialog) {
                CodePushUtil.logMessage("Awaiting user action.");
                statusChanged(exports.SyncStatus.AWAITING_USER_ACTION);
                const dialogOptions = syncOptions.updateDialog;
                const description = dialogOptions.appendReleaseDescription
                    ? dialogOptions.descriptionPrefix + remotePackage.description
                    : "";
                if (remotePackage.isMandatory) {
                    await dialog.Dialog.alert({
                        message: dialogOptions.mandatoryUpdateMessage + description,
                        title: dialogOptions.updateTitle,
                        buttonTitle: dialogOptions.mandatoryContinueButtonLabel,
                    });
                }
                else {
                    const confirmation = await dialog.Dialog.confirm({
                        message: dialogOptions.optionalUpdateMessage + description,
                        title: dialogOptions.updateTitle,
                        okButtonTitle: dialogOptions.optionalInstallButtonLabel,
                        cancelButtonTitle: dialogOptions.optionalIgnoreButtonLabel,
                    });
                    if (!confirmation.value) {
                        CodePushUtil.logMessage("User cancelled the update.");
                        return exports.SyncStatus.UPDATE_IGNORED;
                    }
                }
            }
            statusChanged(exports.SyncStatus.DOWNLOADING_PACKAGE);
            const localPackage = await remotePackage.download(downloadProgress);
            statusChanged(exports.SyncStatus.INSTALLING_UPDATE);
            const mode = await localPackage.install(syncOptions);
            if (mode === exports.InstallMode.ON_NEXT_RESTART) {
                CodePushUtil.logMessage("Update is installed and will be run on the next app restart.");
            }
            else if (mode === exports.InstallMode.ON_NEXT_RESUME) {
                CodePushUtil.logMessage("Update is installed and will be run when the app resumes and the minimum background duration has elapsed.");
            }
            return exports.SyncStatus.UPDATE_INSTALLED;
        }
        /**
         * Returns the default options for the CodePush sync operation.
         * If the options are not defined yet, the static DefaultSyncOptions member will be instantiated.
         */
        getDefaultSyncOptions() {
            if (!CodePush.DefaultSyncOptions) {
                CodePush.DefaultSyncOptions = {
                    ignoreFailedUpdates: true,
                    installMode: exports.InstallMode.ON_NEXT_RESTART,
                    minimumBackgroundDuration: 0,
                    mandatoryInstallMode: exports.InstallMode.IMMEDIATE,
                    updateDialog: false,
                    deploymentKey: undefined
                };
            }
            return CodePush.DefaultSyncOptions;
        }
        /**
         * Returns the default options for the update dialog.
         * Please note that the dialog is disabled by default.
         */
        getDefaultUpdateDialogOptions() {
            if (!CodePush.DefaultUpdateDialogOptions) {
                CodePush.DefaultUpdateDialogOptions = {
                    updateTitle: "Update available",
                    mandatoryUpdateMessage: "An update is available that must be installed.",
                    mandatoryContinueButtonLabel: "Continue",
                    optionalUpdateMessage: "An update is available. Would you like to install it?",
                    optionalInstallButtonLabel: "Install",
                    optionalIgnoreButtonLabel: "Ignore",
                    appendReleaseDescription: false,
                    descriptionPrefix: " Description: "
                };
            }
            return CodePush.DefaultUpdateDialogOptions;
        }
    }
    /**
     * Defines the application statuses reported from the native layer.
     * !!! This enum is defined in native code as well, please make changes accordingly. !!!
     */
    var ReportStatus;
    (function (ReportStatus) {
        ReportStatus[ReportStatus["STORE_VERSION"] = 0] = "STORE_VERSION";
        ReportStatus[ReportStatus["UPDATE_CONFIRMED"] = 1] = "UPDATE_CONFIRMED";
        ReportStatus[ReportStatus["UPDATE_ROLLED_BACK"] = 2] = "UPDATE_ROLLED_BACK";
    })(ReportStatus || (ReportStatus = {}));
    const codePush = new CodePush();
    window.codePush = codePush;

    exports.CodePush = CodePush$1;
    exports.codePush = codePush;

    Object.defineProperty(exports, '__esModule', { value: true });

    return exports;

})({}, acquisitionSdk, filesystem, capacitorExports, device, dialog);
//# sourceMappingURL=plugin.js.map
