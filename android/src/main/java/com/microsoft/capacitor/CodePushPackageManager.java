package com.microsoft.capacitor;

import android.content.Context;

import org.json.JSONException;
import org.json.JSONObject;

import java.io.File;
import java.io.IOException;
import java.io.FileOutputStream;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.StandardCopyOption;

/**
 * Handles update package management.
 */
public class CodePushPackageManager {

    public static final String CODEPUSH_OLD_PACKAGE_PATH = "/codepush/oldPackage.json";
    public static final String CODEPUSH_CURRENT_PACKAGE_PATH = "/codepush/currentPackage.json";

    private Context context;
    private CodePushPreferences codePushPreferences;

    public CodePushPackageManager(Context context, CodePushPreferences codePushPreferences) {
        this.context = context;
        this.codePushPreferences = codePushPreferences;
    }

    private File currentFile() {
        return new File(context.getFilesDir() + CODEPUSH_CURRENT_PACKAGE_PATH);
    }

    private File backupFile() {
        return new File(context.getFilesDir() + CODEPUSH_OLD_PACKAGE_PATH);
    }

    private static void writeManifest(File target, JSONObject manifest) throws IOException {
        File staging = File.createTempFile("codepush-", ".tmp", target.getParentFile());
        try {
            try (FileOutputStream output = new FileOutputStream(staging)) {
                output.write(manifest.toString().getBytes(StandardCharsets.UTF_8));
                output.getFD().sync();
            }
            Files.move(staging.toPath(), target.toPath(), StandardCopyOption.ATOMIC_MOVE, StandardCopyOption.REPLACE_EXISTING);
        } finally {
            staging.delete();
        }
    }

    private static JSONObject readManifest(File file) throws IOException, JSONException {
        return new JSONObject(new String(Files.readAllBytes(file.toPath()), StandardCharsets.UTF_8));
    }

    // 0 identifies an unconfirmed launch, positive values retain the deferred install mode.
    static final String ACTIVATION = "codePushInstallMode";
    static final String MIN_BACKGROUND = "codePushMinimumBackgroundDuration";
    private static final int CONFIRMED = -1;

    public void installManifest(String metadata, InstallOptions options) throws IOException, JSONException {
        JSONObject next = new JSONObject(metadata);
        if (getPendingInstall() == null && currentFile().exists()) {
            writeManifest(backupFile(), readManifest(currentFile()).put(ACTIVATION, CONFIRMED));
        } else if (!currentFile().exists()) {
            Files.deleteIfExists(backupFile().toPath());
        }
        next.put(ACTIVATION, options.installMode.getValue()).put(MIN_BACKGROUND, options.minimumBackgroundDuration);
        writeManifest(currentFile(), next);
    }

    public void revertToPreviousVersion() throws IOException, JSONException {
        CodePushPackageMetadata failedUpdateMetadata = this.getCurrentPackageMetadata();
        CodePushPackageMetadata previous = getOldPackageMetadata();
        if (backupFile().exists()) {
            JSONObject backup = readManifest(backupFile());
            if (previous == null || previous.localPath == null) throw new IOException("Invalid rollback metadata.");
            writeManifest(currentFile(), backup.put(ACTIVATION, CONFIRMED));
        } else {
            Files.deleteIfExists(currentFile().toPath());
        }
        codePushPreferences.clearInstallNeedsConfirmation();
        codePushPreferences.clearPendingInstall();
        if (failedUpdateMetadata != null && (previous == null || !previous.localPath.equals(failedUpdateMetadata.localPath))) {
            if (failedUpdateMetadata.packageHash != null) codePushPreferences.saveFailedUpdate(failedUpdateMetadata.packageHash);
            deleteDeployment(failedUpdateMetadata);
        }
    }

    public boolean cleanDeployments() {
        try {
            Files.deleteIfExists(currentFile().toPath());
            Files.deleteIfExists(backupFile().toPath());
            Utilities.deleteEntryRecursively(new File(context.getFilesDir(), "codepush"));
            return true;
        } catch (IOException error) {
            Utilities.logException(error);
            return false;
        }
    }

    public void pruneUnreferencedVersions() {
        CodePushPackageMetadata current = getCurrentPackageMetadata(), backup = getOldPackageMetadata();
        if ((currentFile().exists() && current == null) || (backupFile().exists() && backup == null)) return;
        File versions = new File(context.getFilesDir(), "codepush/deploy/versions");
        File[] candidates = versions.listFiles();
        if (candidates == null || Files.isSymbolicLink(versions.toPath())) return;
        for (File candidate : candidates) {
            String path = "codepush/deploy/versions/" + candidate.getName();
            if (!candidate.getName().matches("[0-9a-f]{32}") || (current != null && path.equals(current.localPath))
                    || (backup != null && path.equals(backup.localPath))) continue;
            try { Utilities.deleteEntryRecursively(candidate); } catch (IOException error) { Utilities.logException(error); }
        }
    }

    public void cleanOldPackage() throws IOException, JSONException {
        CodePushPackageMetadata oldPackageMetadata = this.getOldPackageMetadata();
        if (oldPackageMetadata != null) {
            CodePushPackageMetadata current = getCurrentPackageMetadata();
            if (current != null && current.localPath != null && !current.localPath.equals(oldPackageMetadata.localPath)) {
                deleteDeployment(oldPackageMetadata);
            }
        }
    }

    private void deleteDeployment(CodePushPackageMetadata metadata) {
        if (metadata.localPath == null) return;
        try {
            File versions = new File(context.getFilesDir(), "codepush/deploy/versions").getCanonicalFile();
            File deployment = new File(context.getFilesDir(), metadata.localPath).getCanonicalFile();
            if (versions.equals(deployment.getParentFile()) && deployment.isDirectory()) {
                Utilities.deleteEntryRecursively(deployment);
            }
        } catch (IOException e) {
            Utilities.logException(e);
        }
    }

    public CodePushPackageMetadata getOldPackageMetadata() {
        String currentPackageFilePath = this.context.getFilesDir() + CODEPUSH_OLD_PACKAGE_PATH;
        return CodePushPackageMetadata.getPackageMetadata(currentPackageFilePath);
    }

    public CodePushPackageMetadata getCurrentPackageMetadata() {
        String currentPackageFilePath = this.context.getFilesDir() + CODEPUSH_CURRENT_PACKAGE_PATH;
        return CodePushPackageMetadata.getPackageMetadata(currentPackageFilePath);
    }

    public String getCachedBinaryHash() {
        return this.codePushPreferences.getCachedBinaryHash();
    }

    public void saveBinaryHash(String binaryHash) {
        this.codePushPreferences.saveBinaryHash(binaryHash);
    }

    public boolean isFailedUpdate(String packageHash) {
        return this.codePushPreferences.isFailedUpdate(packageHash);
    }

    public void clearFailedUpdates() {
        this.codePushPreferences.clearFailedUpdates();
    }

    public void savePendingInstall(InstallOptions options) {
        this.codePushPreferences.savePendingInstall(options);
    }

    public InstallOptions getPendingInstall() {
        CodePushPackageMetadata current = getCurrentPackageMetadata();
        if (current != null && current.activation != null) {
            InstallMode mode = InstallMode.fromValue(current.activation);
            return mode == null || mode == InstallMode.IMMEDIATE ? null : new InstallOptions(mode, current.minimumBackgroundDuration);
        }
        return this.codePushPreferences.getPendingInstall();
    }

    public void clearPendingInstall() {
        this.codePushPreferences.clearPendingInstall();
    }

    public void markInstallNeedsConfirmation() {
        this.codePushPreferences.markInstallNeedsConfirmation();
    }

    public void clearInstallNeedsConfirmation() {
        this.codePushPreferences.clearInstallNeedsConfirmation();
    }

    public boolean installNeedsConfirmation() {
        CodePushPackageMetadata current = getCurrentPackageMetadata();
        if (current != null && current.activation != null) return current.activation == InstallMode.IMMEDIATE.getValue();
        return this.codePushPreferences.installNeedsConfirmation();
    }

    public void transition(boolean confirm) throws IOException, JSONException {
        JSONObject manifest = currentFile().exists() ? readManifest(currentFile()) : null;
        if (manifest != null && manifest.has(ACTIVATION)) {
            writeManifest(currentFile(), manifest.put(ACTIVATION, confirm ? CONFIRMED : InstallMode.IMMEDIATE.getValue()));
        } else if (confirm) {
            clearInstallNeedsConfirmation();
        } else {
            markInstallNeedsConfirmation();
            clearPendingInstall();
        }
    }

    public boolean isBinaryFirstRun() {
        return this.codePushPreferences.isBinaryFirstRun();
    }

    public void clearBinaryFirstRunFlag() {
        this.codePushPreferences.clearBinaryFirstRunFlag();
    }

    public void saveBinaryFirstRunFlag() {
        this.codePushPreferences.saveBinaryFirstRunFlag();
    }
}
