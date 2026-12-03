import { Directory, Filesystem } from "@capacitor/filesystem";
import { CodePushUtil } from "./codePushUtil";
import { FileUtil } from "./fileUtil";
import { InstallMode } from "./installMode";
import { NativeAppInfo } from "./nativeAppInfo";
import { CodePush as NativeCodePush, ReportStatus } from "./nativeCodePushPlugin";
import { Package } from "./package";
/**
 * Defines a local package.
 *
 * !! THIS TYPE IS READ FROM NATIVE CODE AS WELL. ANY CHANGES TO THIS INTERFACE NEEDS TO BE UPDATED IN NATIVE CODE !!
 */
export class LocalPackage extends Package {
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
                await NativeCodePush.unzip({ zipFile: this.localPath, targetDirectory: unzipDir });
            }
            catch (error) {
                throw new Error("Could not unzip package: " + CodePushUtil.getErrorMessage(error));
            }
            candidate = LocalPackage.VersionsDir + "/" + CodePushUtil.createOperationId();
            const deploymentResult = await LocalPackage.handleDeployment(candidate);
            await this.verifyPackage(deploymentResult);
            const startLocation = deploymentResult.deployDir;
            await NativeCodePush.preInstall({ startLocation });
            const packageMetadata = await this.createPackageMetadata(startLocation);
            const installMode = this.isMandatory ? options.mandatoryInstallMode : options.installMode;
            await NativeCodePush.install({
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
                    await NativeCodePush.reportFailed({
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
                await Filesystem.deleteFile({ directory: Directory.Cache, path: "codepush/" + archive + ".zip" }).catch(() => { });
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
        const publicKey = (_a = (await NativeCodePush.getPublicKey())) === null || _a === void 0 ? void 0 : _a.value;
        const signaturePath = deployDir + "/public/.codepushrelease";
        const signature = await FileUtil.fileExists(Directory.Data, signaturePath)
            ? await FileUtil.readFile(Directory.Data, signaturePath)
            : null;
        if (publicKey && !signature)
            throw new Error("The update is missing its required signature.");
        const hash = await NativeCodePush.getPackageHash({ path: deployDir });
        if (!this.packageHash || hash.value !== this.packageHash) {
            throw new Error("The update contents failed the data integrity check.");
        }
        if (publicKey) {
            const signedHash = await NativeCodePush.decodeSignature({ publicKey, signature });
            if (signedHash.value !== this.packageHash)
                throw new Error("The update contents failed the code signing check.");
        }
    }
    static async handleDeployment(newPackageLocation) {
        const manifestFile = {
            directory: Directory.Data,
            path: LocalPackage.DownloadUnzipDir + "/" + LocalPackage.DiffManifestFile
        };
        const isDiffUpdate = await FileUtil.fileExists(manifestFile.directory, manifestFile.path);
        if (!(await FileUtil.directoryExists(Directory.Data, LocalPackage.VersionsDir))) {
            // If directory not exists, create recursive folder
            await Filesystem.mkdir({
                path: LocalPackage.VersionsDir,
                directory: Directory.Data,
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
        const source = { directory: Directory.Data, path: LocalPackage.DownloadUnzipDir };
        const target = { directory: Directory.Data, path: newPackageLocation };
        // TODO: create destination directory if it doesn't exist
        return FileUtil.copyDirectoryEntriesTo(source, target);
    }
    static async handleDiffDeployment(candidate, manifest) {
        const parsed = JSON.parse(await FileUtil.readFile(manifest.directory, manifest.path));
        if (!Array.isArray(parsed === null || parsed === void 0 ? void 0 : parsed.deletedFiles) || !parsed.deletedFiles.every(file => typeof file === "string" && file.length > 0 && !/[\\:\u0000]/.test(file) &&
            file.split("/").every(segment => segment && segment !== "." && segment !== ".."))) {
            throw new Error("Invalid differential update manifest.");
        }
        await NativeCodePush.mergeDiff({ candidate, deletedFiles: parsed.deletedFiles });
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
        if (!(await FileUtil.fileExists(Directory.Data, currentPackagePath))) {
            return;
        }
        const source = {
            directory: Directory.Data,
            path: currentPackagePath
        };
        const destination = {
            directory: Directory.Data,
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
            if (!(await FileUtil.fileExists(Directory.Data, packagePath))) {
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
                installMode: InstallMode.ON_NEXT_RESTART,
                minimumBackgroundDuration: 0,
                mandatoryInstallMode: InstallMode.IMMEDIATE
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
//# sourceMappingURL=localPackage.js.map