import { Directory, Filesystem, GetUriOptions } from "@capacitor/filesystem";

import { Callback, ErrorCallback, SuccessCallback } from "./callbackUtil";
import { CodePushUtil } from "./codePushUtil";
import { FileUtil } from "./fileUtil";
import { InstallMode } from "./installMode";
import { InstallOptions } from "./installOptions";
import { NativeAppInfo } from "./nativeAppInfo";
import { CodePush as NativeCodePush, ReportStatus } from "./nativeCodePushPlugin";
import { ILocalPackage, IPackageInfoMetadata, Package } from "./package";



/**
 * Defines the JSON format of the package diff manifest file.
 */
interface IDiffManifest {
    deletedFiles: string[];
}

/**
 * Defines the result of LocalPackage.handleDeployment execution.
 */
interface DeploymentResult {
    deployDir: string;
    isDiffUpdate: boolean;
}

/**
 * Defines a local package.
 *
 * !! THIS TYPE IS READ FROM NATIVE CODE AS WELL. ANY CHANGES TO THIS INTERFACE NEEDS TO BE UPDATED IN NATIVE CODE !!
 */
export class LocalPackage extends Package implements ILocalPackage {
    public static RootDir: string = "codepush";

    public static DownloadDir: string = LocalPackage.RootDir + "/download";
    private static DownloadUnzipDir: string = LocalPackage.DownloadDir + "/unzipped";
    private static DeployDir: string = LocalPackage.RootDir + "/deploy";
    private static VersionsDir: string = LocalPackage.DeployDir + "/versions";

    public static PackageUpdateFileName: string = "update.zip";
    public static PackageInfoFile: string = "currentPackage.json";
    public static OldPackageInfoFile: string = "oldPackage.json";
    private static DiffManifestFile: string = "hotcodepush.json";

    private static DefaultInstallOptions: InstallOptions;
    private static installing = false;

    /**
     * The local storage path where this package is located.
     */
    localPath: string;
    downloadId?: string;

    /**
     * Indicates if the current application run is the first one after the package was applied.
     */
    isFirstRun: boolean;

    /**
     * Applies this package to the application. The application will be reloaded with this package and on every application launch this package will be loaded.
     * On the first run after the update, the application will wait for a codePush.notifyApplicationReady() call. Once this call is made, the install operation is considered a success.
     * Otherwise, the install operation will be marked as failed, and the application is reverted to its previous version on the next run.
     *
     * @param installOptions Optional parameter used for customizing the installation behavior.
     */
    public async install(installOptions?: InstallOptions): Promise<InstallMode> {
        if (LocalPackage.installing) throw new Error("A CodePush installation is already in progress.");
        LocalPackage.installing = true;
        let candidate: string | undefined;
        const archive = this.downloadId;
        try {
            CodePushUtil.logMessage("Installing update");
            const options = { ...installOptions };
            CodePushUtil.copyUnassignedMembers(LocalPackage.getDefaultInstallOptions(), options);
            const unzipDir = await FileUtil.cleanDataDirectory(LocalPackage.DownloadUnzipDir);
            try {
                await NativeCodePush.unzip({ zipFile: this.localPath, targetDirectory: unzipDir });
            } catch (error) {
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
        } catch (error) {
            if (this.deploymentKey && this.label) {
                try {
                    await NativeCodePush.reportFailed({
                        statusReport: { status: ReportStatus.UPDATE_ROLLED_BACK, label: this.label,
                            appVersion: this.appVersion, deploymentKey: this.deploymentKey },
                        sendNow: true
                    });
                } catch {
                    CodePushUtil.logMessage("Could not persist the failed installation report.");
                }
            }
            if (candidate) await FileUtil.deleteDataDirectory(candidate).catch(() => {});
            if (archive) {
                await Filesystem.deleteFile({ directory: Directory.Cache, path: "codepush/" + archive + ".zip" }).catch(() => {});
                this.downloadId = undefined;
            }

            throw error;
        } finally {
            LocalPackage.installing = false;
        }
    }

    private async verifyPackage({ deployDir, isDiffUpdate }: DeploymentResult): Promise<void> {
        CodePushUtil.logMessage(isDiffUpdate ? "Applying diff update" : "Applying full update");
        const publicKey = (await NativeCodePush.getPublicKey())?.value;
        const signaturePath = deployDir + "/public/.codepushrelease";
        const signature = await FileUtil.fileExists(Directory.Data, signaturePath)
            ? await FileUtil.readFile(Directory.Data, signaturePath)
            : null;
        if (publicKey && !signature) throw new Error("The update is missing its required signature.");

        const hash = await NativeCodePush.getPackageHash({ path: deployDir });
        if (!this.packageHash || hash.value !== this.packageHash) {
            throw new Error("The update contents failed the data integrity check.");
        }
        if (publicKey) {
            const signedHash = await NativeCodePush.decodeSignature({ publicKey, signature });
            if (signedHash.value !== this.packageHash) throw new Error("The update contents failed the code signing check.");
        }
    }

    private static async handleDeployment(newPackageLocation: string): Promise<DeploymentResult> {
        const manifestFile: GetUriOptions = {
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
        } else {
            await LocalPackage.handleCleanDeployment(newPackageLocation);
        }

        return {deployDir: newPackageLocation, isDiffUpdate};
    }

    private async createPackageMetadata(startLocation: string): Promise<IPackageInfoMetadata> {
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

    private static async handleCleanDeployment(newPackageLocation: string): Promise<void> {
        // no diff manifest
        const source: GetUriOptions = {directory: Directory.Data, path: LocalPackage.DownloadUnzipDir};
        const target: GetUriOptions = {directory: Directory.Data, path: newPackageLocation};
        // TODO: create destination directory if it doesn't exist
        return FileUtil.copyDirectoryEntriesTo(source, target);
    }

    private static async handleDiffDeployment(candidate: string, manifest: GetUriOptions): Promise<void> {
        const parsed: IDiffManifest = JSON.parse(await FileUtil.readFile(manifest.directory, manifest.path));
        if (!Array.isArray(parsed?.deletedFiles) || !parsed.deletedFiles.every(file =>
            typeof file === "string" && file.length > 0 && !/[\\:\u0000]/.test(file) &&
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
    public static writeCurrentPackageInformation(packageInfoMetadata: IPackageInfoMetadata, callback: Callback<void>): void {
        var content = JSON.stringify(packageInfoMetadata);
        FileUtil.writeStringToDataFile(content, LocalPackage.RootDir + "/" + LocalPackage.PackageInfoFile, true, callback);
    }

    /**
     * Backs up the current package information to the old package information file.
     * This file is used for recovery in case of an update going wrong.
     * @param callback In case of an error, this function will be called with the error as the fist parameter.
     */
    public static async backupPackageInformationFile(): Promise<void> {
        const currentPackagePath =
            LocalPackage.RootDir + "/" + LocalPackage.PackageInfoFile;
        if (!(await FileUtil.fileExists(Directory.Data, currentPackagePath))) {
            return;
        }

        const source: GetUriOptions = {
            directory: Directory.Data,
            path: currentPackagePath
        };

        const destination: GetUriOptions = {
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
    public static getOldPackage(packageSuccess: SuccessCallback<LocalPackage>, packageError?: ErrorCallback): void {
        LocalPackage.getPackage(LocalPackage.OldPackageInfoFile, packageSuccess, packageError);
    }

    /**
     * Reads package information from a given file.
     *
     * @param packageFile The package file name.
     * @param packageSuccess Callback invoked with the package information.
     * @param packageError Optional callback invoked in case of an error.
     */
    public static async getPackage(packageFile: string, packageSuccess: SuccessCallback<LocalPackage>, packageError?: ErrorCallback): Promise<void> {
        var handleError = (e: Error) => {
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
            const packageInfo: IPackageInfoMetadata = JSON.parse(content);
            LocalPackage.getLocalPackageFromMetadata(packageInfo).then(packageSuccess, packageError);
        } catch (e) {
            handleError(e);
        }
    }

    private static async getLocalPackageFromMetadata(metadata: IPackageInfoMetadata): Promise<LocalPackage> {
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

    public static getCurrentOrDefaultPackage(): Promise<LocalPackage> {
        return LocalPackage.getPackageInfoOrDefault(LocalPackage.PackageInfoFile);
    }

    public static async getOldOrDefaultPackage(): Promise<LocalPackage> {
        return LocalPackage.getPackageInfoOrDefault(LocalPackage.OldPackageInfoFile);
    }

    public static async getPackageInfoOrDefault(packageFile: string): Promise<LocalPackage> {
        return new Promise<LocalPackage>((resolve, reject) => {
            const packageFailure = async () => {
                /**
                 * For the default package we need the app version,
                 * and ideally the hash of the binary contents.
                 */
                let appVersion;
                try {
                    appVersion = await NativeAppInfo.getApplicationVersion();
                } catch (appVersionError) {
                    CodePushUtil.logError("Could not get application version." + appVersionError);
                    reject(appVersionError);
                    return;
                }

                const defaultPackage: LocalPackage = new LocalPackage();
                defaultPackage.appVersion = appVersion;
                try {
                    defaultPackage.packageHash = await NativeAppInfo.getBinaryHash();
                } catch (binaryHashError) {
                    CodePushUtil.logError("Could not get binary hash." + binaryHashError);
                }

                resolve(defaultPackage);
            };

            LocalPackage.getPackage(packageFile, resolve as any, packageFailure);
        });
    }

    public static getPackageInfoOrNull(packageFile: string, packageSuccess: SuccessCallback<LocalPackage>, packageError?: ErrorCallback): void {
        LocalPackage.getPackage(packageFile, packageSuccess, packageSuccess.bind(null, null));
    }

    /**
     * Returns the default options for the CodePush install operation.
     * If the options are not defined yet, the static DefaultInstallOptions member will be instantiated.
     */
    private static getDefaultInstallOptions(): InstallOptions {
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
