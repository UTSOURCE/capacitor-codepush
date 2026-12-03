var capacitorPlugin = (function (exports, filesystem, core, device, dialog) {
    'use strict';

    class CodePushError extends Error {
        constructor(message) {
            super(message);
            Object.setPrototypeOf(this, CodePushError.prototype);
        }
    }
    class CodePushHttpError extends CodePushError {
        constructor(message) {
            super(message);
            Object.setPrototypeOf(this, CodePushHttpError.prototype);
        }
    }
    class CodePushDeployStatusError extends CodePushError {
        constructor(message) {
            super(message);
            Object.setPrototypeOf(this, CodePushDeployStatusError.prototype);
        }
    }
    class CodePushPackageError extends CodePushError {
        constructor(message) {
            super(message);
            Object.setPrototypeOf(this, CodePushPackageError.prototype);
        }
    }

    class AcquisitionStatus {
    }
    AcquisitionStatus.DeploymentSucceeded = "DeploymentSucceeded";
    AcquisitionStatus.DeploymentFailed = "DeploymentFailed";
    class AcquisitionManager {
        constructor(httpRequester, configuration) {
            this.BASE_URL_PART = "appcenter.ms";
            this._publicPrefixUrl = "v0.1/public/codepush/";
            this.isRecoverable = (statusCode) => statusCode >= 500 || statusCode === 408 || statusCode === 429;
            this._httpRequester = httpRequester;
            this._serverUrl = configuration.serverUrl;
            if (this._serverUrl.slice(-1) !== "/") {
                this._serverUrl += "/";
            }
            this._appVersion = configuration.appVersion;
            this._clientUniqueId = configuration.clientUniqueId;
            this._deploymentKey = configuration.deploymentKey;
            this._ignoreAppVersion = configuration.ignoreAppVersion;
        }
        handleRequestFailure() {
            if (this._serverUrl.includes(this.BASE_URL_PART) && !this.isRecoverable(this._statusCode)) {
                AcquisitionManager._apiCallsDisabled = true;
            }
        }
        queryUpdateWithCurrentPackage(currentPackage, callback) {
            if (AcquisitionManager._apiCallsDisabled) {
                console.log(`[CodePush] Api calls are disabled, skipping API call`);
                callback(/*error=*/ null, /*remotePackage=*/ null);
                return;
            }
            if (!currentPackage || !currentPackage.appVersion) {
                throw new CodePushPackageError("Calling common acquisition SDK with incorrect package"); // Unexpected; indicates error in our implementation
            }
            var updateRequest = {
                deployment_key: this._deploymentKey,
                app_version: currentPackage.appVersion,
                package_hash: currentPackage.packageHash,
                is_companion: this._ignoreAppVersion,
                label: currentPackage.label,
                client_unique_id: this._clientUniqueId
            };
            var requestUrl = this._serverUrl + this._publicPrefixUrl + "update_check?" + queryStringify(updateRequest);
            this._httpRequester.request(0 /* Http.Verb.GET */, requestUrl, (error, response) => {
                if (error) {
                    callback(error, /*remotePackage=*/ null);
                    return;
                }
                if (response.statusCode < 200 || response.statusCode >= 300) {
                    let errorMessage;
                    this._statusCode = response.statusCode;
                    this.handleRequestFailure();
                    if (response.statusCode === 0) {
                        errorMessage = `Could not reach the CodePush server (HTTP status 0).`;
                    }
                    else {
                        errorMessage = `CodePush update check failed (HTTP ${response.statusCode}).`;
                    }
                    callback(new CodePushHttpError(errorMessage), /*remotePackage=*/ null);
                    return;
                }
                try {
                    var responseObject = JSON.parse(response.body);
                    var updateInfo = responseObject.update_info;
                }
                catch (_a) {
                    callback(new CodePushHttpError("Invalid CodePush update response."), /*remotePackage=*/ null);
                    return;
                }
                if (!updateInfo) {
                    callback(error, /*remotePackage=*/ null);
                    return;
                }
                else if (updateInfo.update_app_version) {
                    callback(/*error=*/ null, { updateAppVersion: true, appVersion: updateInfo.target_binary_range });
                    return;
                }
                else if (!updateInfo.is_available) {
                    callback(/*error=*/ null, /*remotePackage=*/ null);
                    return;
                }
                var remotePackage = {
                    deploymentKey: this._deploymentKey,
                    description: updateInfo.description,
                    label: updateInfo.label,
                    appVersion: updateInfo.target_binary_range,
                    isMandatory: updateInfo.is_mandatory,
                    packageHash: updateInfo.package_hash,
                    packageSize: updateInfo.package_size,
                    downloadUrl: updateInfo.download_url
                };
                callback(/*error=*/ null, remotePackage);
            });
        }
        reportStatusDeploy(deployedPackage, status, previousLabelOrAppVersion, previousDeploymentKey, callback) {
            if (AcquisitionManager._apiCallsDisabled) {
                console.log(`[CodePush] Api calls are disabled, skipping API call`);
                callback(/*error*/ null, /*not used*/ null);
                return;
            }
            var url = this._serverUrl + this._publicPrefixUrl + "report_status/deploy";
            var body = {
                app_version: this._appVersion,
                deployment_key: this._deploymentKey
            };
            if (this._clientUniqueId) {
                body.client_unique_id = this._clientUniqueId;
            }
            if (deployedPackage) {
                body.label = deployedPackage.label;
                body.app_version = deployedPackage.appVersion;
                switch (status) {
                    case AcquisitionStatus.DeploymentSucceeded:
                    case AcquisitionStatus.DeploymentFailed:
                        body.status = status;
                        break;
                    default:
                        if (callback) {
                            if (!status) {
                                callback(new CodePushDeployStatusError("Missing status argument."), /*not used*/ null);
                            }
                            else {
                                callback(new CodePushDeployStatusError("Unrecognized status \"" + status + "\"."), /*not used*/ null);
                            }
                        }
                        return;
                }
            }
            if (previousLabelOrAppVersion) {
                body.previous_label_or_app_version = previousLabelOrAppVersion;
            }
            if (previousDeploymentKey) {
                body.previous_deployment_key = previousDeploymentKey;
            }
            callback = typeof arguments[arguments.length - 1] === "function" && arguments[arguments.length - 1];
            this._httpRequester.request(2 /* Http.Verb.POST */, url, JSON.stringify(body), (error, response) => {
                if (callback) {
                    if (error) {
                        callback(error, /*not used*/ null);
                        return;
                    }
                    if (response.statusCode < 200 || response.statusCode >= 300) {
                        this._statusCode = response.statusCode;
                        this.handleRequestFailure();
                        callback(new CodePushHttpError(`CodePush status report failed (HTTP ${response.statusCode}).`), /*not used*/ null);
                        return;
                    }
                    callback(/*error*/ null, /*not used*/ null);
                }
            });
        }
        reportStatusDownload(downloadedPackage, callback) {
            if (AcquisitionManager._apiCallsDisabled) {
                console.log(`[CodePush] Api calls are disabled, skipping API call`);
                callback(/*error*/ null, /*not used*/ null);
                return;
            }
            var url = this._serverUrl + this._publicPrefixUrl + "report_status/download";
            var body = {
                client_unique_id: this._clientUniqueId,
                deployment_key: this._deploymentKey,
                label: downloadedPackage.label
            };
            this._httpRequester.request(2 /* Http.Verb.POST */, url, JSON.stringify(body), (error, response) => {
                if (callback) {
                    if (error) {
                        callback(error, /*not used*/ null);
                        return;
                    }
                    if (response.statusCode < 200 || response.statusCode >= 300) {
                        this._statusCode = response.statusCode;
                        this.handleRequestFailure();
                        callback(new CodePushHttpError(`CodePush status report failed (HTTP ${response.statusCode}).`), /*not used*/ null);
                        return;
                    }
                    callback(/*error*/ null, /*not used*/ null);
                }
            });
        }
    }
    AcquisitionManager._apiCallsDisabled = false;
    function queryStringify(object) {
        var queryString = "";
        var isFirst = true;
        for (var property in object) {
            if (object.hasOwnProperty(property)) {
                var value = object[property];
                if (value !== null && typeof value !== "undefined") {
                    if (!isFirst) {
                        queryString += "&";
                    }
                    queryString += encodeURIComponent(property) + "=";
                    queryString += encodeURIComponent(value);
                }
                isFirst = false;
            }
        }
        return queryString;
    }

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
    // Keep these values aligned with the Android and iOS deployment report formats.
    var ReportStatus;
    (function (ReportStatus) {
        ReportStatus[ReportStatus["STORE_VERSION"] = 0] = "STORE_VERSION";
        ReportStatus[ReportStatus["UPDATE_CONFIRMED"] = 1] = "UPDATE_CONFIRMED";
        ReportStatus[ReportStatus["UPDATE_ROLLED_BACK"] = 2] = "UPDATE_ROLLED_BACK";
    })(ReportStatus || (ReportStatus = {}));
    // Capacitor uses these native method headers to dispatch plugin proxy calls.
    function supportsNativeDiff() {
        var _a, _b;
        const runtime = core.Capacitor;
        return ((_b = (_a = runtime.PluginHeaders) === null || _a === void 0 ? void 0 : _a.find(plugin => plugin.name === "CodePush")) === null || _b === void 0 ? void 0 : _b.methods.some(method => method.name === "mergeDiff")) === true;
    }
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
                if (this.deploymentKey && this.label) {
                    try {
                        await CodePush$1.reportFailed({
                            statusReport: { status: ReportStatus.UPDATE_ROLLED_BACK, label: this.label,
                                appVersion: this.appVersion, deploymentKey: this.deploymentKey },
                            sendNow: true
                        });
                    }
                    catch (_a) {
                        CodePushUtil.logMessage("Could not persist the failed installation report.");
                    }
                }
                if (candidate)
                    await FileUtil.deleteDataDirectory(candidate).catch(() => { });
                if (archive) {
                    await filesystem.Filesystem.deleteFile({ directory: filesystem.Directory.Cache, path: "codepush/" + archive + ".zip" }).catch(() => { });
                    this.downloadId = undefined;
                }
                throw error;
            }
            finally {
                LocalPackage.installing = false;
            }
        }
        async verifyPackage({ deployDir, isDiffUpdate }) {
            var _a;
            CodePushUtil.logMessage(isDiffUpdate ? "Applying diff update" : "Applying full update");
            const publicKey = (_a = (await CodePush$1.getPublicKey())) === null || _a === void 0 ? void 0 : _a.value;
            const signaturePath = deployDir + "/public/.codepushrelease";
            const signature = await FileUtil.fileExists(filesystem.Directory.Data, signaturePath)
                ? await FileUtil.readFile(filesystem.Directory.Data, signaturePath)
                : null;
            if (publicKey && !signature)
                throw new Error("The update is missing its required signature.");
            const hash = await CodePush$1.getPackageHash({ path: deployDir });
            if (!this.packageHash || hash.value !== this.packageHash) {
                throw new Error("The update contents failed the data integrity check.");
            }
            if (publicKey) {
                const signedHash = await CodePush$1.decodeSignature({ publicKey, signature });
                if (signedHash.value !== this.packageHash)
                    throw new Error("The update contents failed the code signing check.");
            }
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
     * XMLHttpRequest-based implementation of Http.Requester.
     */
    class HttpRequester {
        constructor(contentType, receiptId) {
            this.contentType = contentType;
            this.receiptId = receiptId;
        }
        static supportsDownloadReceipts(serverUrl) {
            return HttpRequester.receiptServers.has(serverUrl.replace(/\/+$/, ""));
        }
        static sendDownloadReceipt(config, deploymentKey, label, id) {
            const requester = new HttpRequester("application/json", id);
            const url = config.serverUrl.replace(/\/+$/, "") + "/v0.1/public/codepush/report_status/download";
            const body = { deployment_key: deploymentKey, client_unique_id: config.clientUniqueId, label };
            return new Promise((resolve, reject) => {
                requester.request(2 /* Http.Verb.POST */, url, JSON.stringify(body), (error, response) => {
                    if (error)
                        reject(error);
                    else if (response.statusCode === 200 && response.body === "OK")
                        resolve();
                    else
                        reject(new Error("Download receipt was not acknowledged."));
                });
            });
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
            if (this.receiptId)
                headers["X-CodePush-Receipt-Id"] = this.receiptId;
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
                if (methodName === "GET" && nativeRes.status === 200) {
                    const endpoint = new URL(url);
                    if (endpoint.pathname.endsWith(HttpRequester.updatePath)) {
                        const server = endpoint.origin + endpoint.pathname.slice(0, -HttpRequester.updatePath.length);
                        const supported = Object.entries(nativeRes.headers || {}).some(([name, value]) => name.toLowerCase() === "x-codepush-download-receipts" && value === "1");
                        if (supported)
                            HttpRequester.receiptServers.add(server);
                        else
                            HttpRequester.receiptServers.delete(server);
                    }
                }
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
    HttpRequester.receiptServers = new Set();
    HttpRequester.updatePath = "/v0.1/public/codepush/update_check";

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
                const device$1 = await device.Device.getId();
                Sdk.DefaultConfiguration = {
                    deploymentKey,
                    serverUrl,
                    ignoreAppVersion: false,
                    appVersion,
                    clientUniqueId: device$1.identifier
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
            const abortReason = () => signal.reason || new DOMException("Download cancelled.", "AbortError");
            const throwIfAborted = () => { if (signal.aborted)
                throw abortReason(); };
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
                    throwIfAborted();
                    try {
                        const result = await CodePush$1.downloadUpdate({ id, url: this.downloadUrl, progress: !!downloadProgress });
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
                    await filesystem.Filesystem.deleteFile({ directory: filesystem.Directory.Cache, path: "codepush/" + id + ".zip" }).catch(() => { });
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
        constructor() {
            this.sendingDeployments = new Set();
        }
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
        async reportStatus(status, label, appVersion, deploymentKey, lastVersionLabelOrAppVersion, lastVersionDeploymentKey) {
            const failure = status === ReportStatus.UPDATE_ROLLED_BACK;
            if (!failure && status !== ReportStatus.STORE_VERSION && status !== ReportStatus.UPDATE_CONFIRMED)
                return;
            const report = { status, label, appVersion, deploymentKey, lastVersionLabelOrAppVersion, lastVersionDeploymentKey };
            const identity = JSON.stringify([status, label, appVersion, deploymentKey]);
            if (this.sendingDeployments.has(identity))
                return;
            this.sendingDeployments.add(identity);
            try {
                const sameVersion = (label || appVersion) === lastVersionLabelOrAppVersion && deploymentKey === lastVersionDeploymentKey;
                if (failure || !sameVersion) {
                    const pkg = status === ReportStatus.STORE_VERSION ? null : {
                        label, appVersion, deploymentKey, description: null, isMandatory: false,
                        packageHash: null, packageSize: null, failedInstall: false
                    };
                    try {
                        await new Promise((resolve, reject) => {
                            void Sdk.reportStatusDeploy(pkg, failure ? AcquisitionStatus.DeploymentFailed : AcquisitionStatus.DeploymentSucceeded, deploymentKey, lastVersionLabelOrAppVersion, lastVersionDeploymentKey, error => error ? reject(error) : resolve()).catch(reject);
                        });
                    }
                    catch (_a) {
                        // Earlier native versions remove retry records before invoking this callback.
                        await CodePush$1.reportFailed({ statusReport: report });
                        return;
                    }
                }
                await CodePush$1.reportSucceeded({ statusReport: report });
            }
            catch (_b) {
                CodePushUtil.logMessage("Could not update the deployment report queue.");
            }
            finally {
                this.sendingDeployments.delete(identity);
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
                let installedHash;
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
                                if (installedHash && remotePackage.packageHash === installedHash)
                                    return appUpToDate();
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
                        installedHash = localPackage.packageHash;
                        const request = supportsNativeDiff() ? localPackage : Object.assign(Object.assign({}, localPackage), { packageHash: undefined });
                        acquisitionManager.queryUpdateWithCurrentPackage(request, callback);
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
    const codePush = new CodePush();
    window.codePush = codePush;

    exports.CodePush = CodePush$1;
    exports.codePush = codePush;

    Object.defineProperty(exports, '__esModule', { value: true });

    return exports;

})({}, filesystem, capacitorExports, device, dialog);
//# sourceMappingURL=plugin.js.map
