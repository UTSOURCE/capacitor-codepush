package com.microsoft.capacitor;

import android.content.pm.PackageManager;

import android.util.Base64;
import android.webkit.WebView;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.nimbusds.jose.JWSVerifier;
import com.nimbusds.jose.crypto.RSASSAVerifier;
import com.nimbusds.jwt.SignedJWT;

import org.json.JSONException;
import org.json.JSONObject;

import java.io.File;
import java.io.IOException;
import java.net.MalformedURLException;
import java.net.URI;
import java.net.URL;
import java.security.KeyFactory;
import java.security.PublicKey;
import java.security.interfaces.RSAPublicKey;
import java.security.spec.X509EncodedKeySpec;
import java.util.Date;
import java.util.Map;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

/**
 * Native Android CodePush Capacitor Plugin.
 */
@CapacitorPlugin(name="CodePush")
public class CodePush extends Plugin {

    private static final String DEPLOYMENT_KEY_PREFERENCE = "ANDROID_DEPLOY_KEY";
    private static final String PUBLIC_KEY_PREFERENCE = "ANDROID_PUBLIC_KEY";
    private static final String SERVER_URL_PREFERENCE = "SERVER_URL";
    private static final String WWW_ASSET_PATH_PREFIX = "file:///android_asset/public/";
    private static final String NEW_LINE = System.getProperty("line.separator");
    private static boolean ShouldClearHistoryOnLoad = false;
    private static final ExecutorService downloadExecutor = Executors.newCachedThreadPool();
    private final Map<String, UpdateDownload> downloads = new ConcurrentHashMap<>();
    private CodePushPackageManager codePushPackageManager;
    private CodePushReportingManager codePushReportingManager;
    private StatusReport rollbackStatusReport;
    private boolean pluginDestroyed = false;
    private boolean didUpdate = false;
    private boolean didStartApp = false;
    private boolean activationFailed;
    private volatile String navigation;
    private static final ExecutorService fileExecutor = Executors.newFixedThreadPool(2);

    @PluginMethod
    public void mergeDiff(PluginCall call) {
        CodePushPackageMetadata baseline = codePushPackageManager.getPendingInstall() == null
            ? codePushPackageManager.getCurrentPackageMetadata() : codePushPackageManager.getOldPackageMetadata();
        fileExecutor.execute(() -> {
            try {
                DiffMerge.prepare(getContext().getFilesDir().toPath(), getContext().getAssets(),
                    call.getString("candidate"), baseline == null ? null : baseline.localPath, call.getArray("deletedFiles"));
                call.resolve();
            } catch (Exception e) {
                call.reject("Could not prepare differential update.", e);
            }
        });
    }

    private void showDeployment(String location) {
        if (!codePushPackageManager.installNeedsConfirmation()) {
            navigation = null;
            bridge.setServerBasePath(getBasePathForPackage(location));
            return;
        }
        String token = java.util.UUID.randomUUID().toString();
        navigation = token;
        String url = android.net.Uri.parse(bridge.getAppUrl()).buildUpon()
            .appendQueryParameter("codePushNavigation", token).build().toString();
        bridge.getLocalServer().hostFiles(getBasePathForPackage(location));
        bridge.getWebView().post(() -> bridge.getWebView().loadUrl(url));
    }
    private long lastPausedTimeMs = 0;

    @Override
    public void load() {
        super.load();
        bridge.injectScriptBeforeLoad("codepush-ready.js");
        CodePushPreferences codePushPreferences = new CodePushPreferences(getContext());
        codePushPackageManager = new CodePushPackageManager(getContext(), codePushPreferences);
        codePushReportingManager = new CodePushReportingManager(getActivity(), codePushPreferences);
    }

    @PluginMethod()
    public void getDeploymentKey(PluginCall call) {
        this.returnStringPreference(DEPLOYMENT_KEY_PREFERENCE, call);
    }

    @PluginMethod()
    public void getServerURL(PluginCall call) {
        this.returnStringPreference(SERVER_URL_PREFERENCE, call);
    }

    private JSObject jsObjectValue(String value) {
        // TODO: fix all client calls
        JSObject ret = new JSObject();
        ret.put("value", value);
        return ret;
    }

    private JSObject jsObjectValue(boolean value) {
        // TODO: fix all client calls
        JSObject ret = new JSObject();
        ret.put("value", value);
        return ret;
    }

    @PluginMethod()
    public void getPublicKey(PluginCall call) {
        String publicKey = getConfig().getString(PUBLIC_KEY_PREFERENCE);
        call.resolve(jsObjectValue(publicKey));
    }

    @PluginMethod()
    public void decodeSignature(final PluginCall call) {
        fileExecutor.execute(() -> {
            try {
                // TODO: fix client
                String stringPublicKey = call.getString("publicKey");

                final PublicKey publicKey;
                try {
                    publicKey = parsePublicKey(stringPublicKey);
                } catch (CodePushException e) {
                    call.reject("Error occurred while creating the a public key" + e.getMessage());
                    return;
                }

                // TODO: fix client
                final String signature = call.getString("signature");

                final Map<String, Object> claims;
                try {
                    claims = verifyAndDecodeJWT(signature, publicKey);
                } catch (CodePushException e) {
                    call.reject("The update could not be verified because it was not signed by a trusted party. " + e.getMessage());
                    return;
                }

                final String contentHash = (String) claims.get("contentHash");
                if (contentHash == null) {
                    call.reject("The update could not be verified because the signature did not specify a content hash.");
                    return;
                }
                call.resolve(jsObjectValue(contentHash));

            } catch (Exception e) {
                call.reject("Unknown error occurred during signature decoding. " + e.getMessage());
            }
        });
    }

    private PublicKey parsePublicKey(String stringPublicKey) throws CodePushException {
        try {
            stringPublicKey = stringPublicKey
                    .replace("-----BEGIN PUBLIC KEY-----", "")
                    .replace("-----END PUBLIC KEY-----", "")
                    .replace("&#xA;", "") //gradle automatically replaces new line to &#xA;
                    .replace(NEW_LINE, "");
            byte[] byteKey = Base64.decode(stringPublicKey.getBytes(), Base64.DEFAULT);
            X509EncodedKeySpec X509Key = new X509EncodedKeySpec(byteKey);
            KeyFactory kf = KeyFactory.getInstance("RSA");
            return kf.generatePublic(X509Key);
        } catch (Exception e) {
            throw new CodePushException(e);
        }
    }

    private Map<String, Object> verifyAndDecodeJWT(String jwt, PublicKey publicKey) throws CodePushException {
        try {
            SignedJWT signedJWT = SignedJWT.parse(jwt);
            JWSVerifier verifier = new RSASSAVerifier((RSAPublicKey) publicKey);
            if (signedJWT.verify(verifier)) {
                Map<String, Object> claims = signedJWT.getJWTClaimsSet().getClaims();
                Utilities.logMessage("JWT signature verified.");
                return claims;
            }
            throw new CodePushException("JWT verification failed: wrong signature");
        } catch (Exception e) {
            throw new CodePushException(e);
        }
    }

    @PluginMethod()
    public void getBinaryHash(final PluginCall call) {
        String cachedBinaryHash = codePushPackageManager.getCachedBinaryHash();
        if (cachedBinaryHash == null) {
            fileExecutor.execute(() -> {
                try {
                    String binaryHash = UpdateHashUtils.getBinaryHash(getActivity());
                    codePushPackageManager.saveBinaryHash(binaryHash);
                    call.resolve(jsObjectValue(binaryHash));
                } catch (Exception e) {
                    call.reject("An error occurred when trying to get the hash of the binary contents. " + e.getMessage());
                }
            });
        } else {
            call.resolve(jsObjectValue(cachedBinaryHash));
        }
    }

    @PluginMethod()
    public void getDataEntryType(PluginCall call) {
        String relativePath = call.getString("path");
        JSObject ret = new JSObject();

        if (relativePath == null) {
            ret.put("value", JSONObject.NULL);
            call.resolve(ret);
            return;
        }

        File target = new File(getContext().getFilesDir(), relativePath);
        if (!target.exists()) {
            ret.put("value", JSONObject.NULL);
        } else {
            ret.put("value", target.isDirectory() ? "directory" : "file");
        }

        call.resolve(ret);
    }

    @PluginMethod()
    public void getPackageHash(final PluginCall call) {
        fileExecutor.execute(() -> {
            try {
                // TODO: fix client side
                String binaryHash = UpdateHashUtils.getHashForPath(getActivity(), call.getString("path") + "/public");
                call.resolve(jsObjectValue(binaryHash));
            } catch (Exception e) {
                call.reject("An error occurred when trying to get the hash of the binary contents. " + e.getMessage());
            }
        });
    }

    @PluginMethod()
    public void unzip(final PluginCall call) {
        fileExecutor.execute(() -> {
            try {
                File zipFile = new File(new URI(call.getString("zipFile")));
                File targetDirectory = new File(new URI(call.getString("targetDirectory")));
                Utilities.unzip(zipFile, targetDirectory);
                call.resolve();
            } catch (Exception e) {
                call.reject("An error occurred when trying to unzip package. " + e.getMessage());
            }
        });
    }

    @PluginMethod()
    public void notifyApplicationReady(PluginCall call) {
        if (activationFailed) {
            call.reject("Could not restore the update. Restart to retry.");
            return;
        }
        boolean awaitingConfirmation = this.codePushPackageManager.installNeedsConfirmation();
        if (awaitingConfirmation) {
            if (navigation == null || !navigation.equals(call.getString("navigation"))) {
                call.reject("The running document does not own this update.");
                return;
            }
            try {
                codePushPackageManager.transition(true);
            } catch (Exception e) {
                call.reject("Could not confirm the update.", e);
                return;
            }
        }
        if (this.codePushPackageManager.isBinaryFirstRun()) {
            // Report first run of a binary version app
            this.codePushPackageManager.saveBinaryFirstRunFlag();
            try {
                String appVersion = Utilities.getAppVersionName(bridge.getContext());
                codePushReportingManager.saveFailedReport(new StatusReport(ReportingStatus.STORE_VERSION, null, appVersion, getConfig().getString(DEPLOYMENT_KEY_PREFERENCE)));
            } catch (PackageManager.NameNotFoundException e) {
                // Should not happen unless the appVersion is not specified, in which case we can't report anything anyway.
                e.printStackTrace();
            }
        } else if (awaitingConfirmation) {
            // Report CodePush update installation that has not been confirmed yet
            CodePushPackageMetadata currentMetadata = this.codePushPackageManager.getCurrentPackageMetadata();
            codePushReportingManager.saveFailedReport(new StatusReport(ReportingStatus.UPDATE_CONFIRMED, currentMetadata.label, currentMetadata.appVersion, currentMetadata.deploymentKey));
        } else if (rollbackStatusReport != null) {
            codePushReportingManager.saveFailedReport(rollbackStatusReport);
            rollbackStatusReport = null;
        }
        codePushReportingManager.flush(bridge.getWebView());


        // Mark the update as confirmed and not requiring a rollback
        if (awaitingConfirmation) {
            this.cleanOldPackageSilently();
        }
        call.resolve();
    }

    @PluginMethod()
    public void isFirstRun(PluginCall call) {
        boolean isFirstRun = false;
        // TODO: fix client side
        String packageHash = call.getString("packageHash");
        CodePushPackageMetadata currentPackageMetadata = codePushPackageManager.getCurrentPackageMetadata();
        if (null != currentPackageMetadata) {
            /* This is the first run for a package if we just updated, and the current package hash matches the one provided. */
            isFirstRun = (null != packageHash
                    && !packageHash.isEmpty()
                    && packageHash.equals(currentPackageMetadata.packageHash)
                    && didUpdate);
        }
        call.resolve(jsObjectValue(isFirstRun));
    }

    @PluginMethod()
    public void isPendingUpdate(PluginCall call) {
        try {
            InstallOptions pendingInstall = this.codePushPackageManager.getPendingInstall();
            call.resolve(jsObjectValue(pendingInstall != null));
        } catch (Exception e) {
            call.reject("An error occurred. " + e.getMessage());
        }
    }

    @PluginMethod()
    public void isFailedUpdate(PluginCall call) {
        // TODO: fix client side
        final String packageHash = call.getString("packageHash");
        boolean isFailedUpdate = this.codePushPackageManager.isFailedUpdate(packageHash);
        call.resolve(jsObjectValue(isFailedUpdate));
    }

    @PluginMethod()
    public void install(PluginCall call) {
        try {
            final String startLocation = call.getString("startLocation");
            final InstallMode installMode = InstallMode.fromValue(call.getInt("installMode"));
            final int minimumBackgroundDuration = call.getInt("minimumBackgroundDuration", 0);

            File startPage = this.getStartPageForPackage(startLocation);
            if (startPage == null || installMode == null || bridge.getWebView() == null) {
                call.reject("Could not find the package start page or install mode.");
                return;
            }

            boolean immediate = InstallMode.IMMEDIATE.equals(installMode);
            String metadata = call.getString("packageMetadata");
            if (metadata != null) {
                if (this.codePushPackageManager.installNeedsConfirmation()) {
                    call.reject("The running update must be confirmed before installing another update.");
                    return;
                }
                codePushPackageManager.installManifest(metadata, new InstallOptions(installMode, minimumBackgroundDuration));
                didUpdate = immediate;
            } else if (immediate) {
                this.codePushPackageManager.clearPendingInstall();
                markUpdate();
            } else {
                InstallOptions pendingInstall = new InstallOptions(installMode, minimumBackgroundDuration);
                this.codePushPackageManager.savePendingInstall(pendingInstall);
            }

            File archive = getDownloadArchive(call.getString("downloadId"));
            if (archive != null) archive.delete();
            call.resolve();
            if (immediate) showDeployment(startLocation);
        } catch (Exception e) {
            call.reject("Could not read webview URL: " + e.getMessage());
        }
    }

    private File getDownloadArchive(String id) {
        if (id == null || !id.matches("[0-9a-f]{32}")) return null;
        return new File(getContext().getCacheDir(), "codepush/" + id + ".zip");
    }

    @PluginMethod()
    public void downloadUpdate(PluginCall call) {
        String id = call.getString("id");
        File archive = getDownloadArchive(id);
        String address = call.getString("url");
        URL url;
        try {
            url = new URL(address);
        } catch (MalformedURLException e) {
            call.reject("Invalid update download URL.");
            return;
        }
        if (archive == null || url.getHost().isEmpty() || !"https".equals(url.getProtocol())) {
            call.reject("Invalid update download request.");
            return;
        }

        UpdateDownload download = new UpdateDownload();
        if (downloads.putIfAbsent(id, download) != null) {
            call.reject("This update is already downloading.");
            return;
        }
        UpdateDownload.Progress progress = call.getBoolean("progress", false) ? (received, total) ->
            bridge.execute(() -> notifyListeners("codePushDownloadProgress",
                new JSObject().put("id", id).put("receivedBytes", received).put("totalBytes", total))) : null;
        downloadExecutor.execute(() -> {
            try {
                File directory = archive.getParentFile();
                if (!directory.mkdirs() && !directory.isDirectory()) throw new IOException("Could not create update download directory.");
                download.download(url, archive, progress);
            } catch (IOException | RuntimeException e) {
                downloads.remove(id, download);
                call.reject("Update download failed. " + e.getMessage());
                return;
            }
            downloads.remove(id, download);
            call.resolve(jsObjectValue(archive.toURI().toString()));
        });
    }

    @PluginMethod()
    public void cancelDownload(PluginCall call) {
        String id = call.getString("id");
        UpdateDownload download = id == null ? null : downloads.get(id);
        if (download != null) {
            download.cancel();
        } else if (getDownloadArchive(id) != null && call.getString("url") != null) {
            try {
                UpdateDownload.discardPartial(new URL(call.getString("url")), getDownloadArchive(id).getParentFile());
            } catch (MalformedURLException ignored) {}
        }
        call.resolve();
    }

    @Override
    protected void handleOnDestroy() {
        for (UpdateDownload download : downloads.values()) {
            downloadExecutor.execute(download::cancel);
        }
        super.handleOnDestroy();
    }

    @PluginMethod()
    public void reportFailed(PluginCall call) {
        try {
            StatusReport statusReport = StatusReport.deserialize(call.getObject("statusReport"));
            if (Boolean.TRUE.equals(call.getBoolean("sendNow", false))) {
                codePushReportingManager.reportStatus(statusReport, bridge.getWebView());
            } else {
                codePushReportingManager.saveFailedReport(statusReport);
            }
            call.resolve();
        } catch (JSONException e) {
            Utilities.logException(e);
            call.reject("Failed to report failed");
        }
    }

    @PluginMethod()
    public void reportSucceeded(PluginCall call) {
        try {
            StatusReport statusReport = StatusReport.deserialize(call.getObject("statusReport"));
            codePushReportingManager.saveSuccessfulReport(statusReport);
            call.resolve();
        } catch (JSONException e) {
            Utilities.logException(e);
            call.reject("Failed to report succeeded");
        }
    }

    @PluginMethod()
    public void restartApplication(PluginCall call) {
        try {
            /* check if we have a deployed package already */
            CodePushPackageMetadata deployedPackageMetadata = this.codePushPackageManager.getCurrentPackageMetadata();
            if (deployedPackageMetadata != null) {
                call.resolve();
                didStartApp = false;
                handleOnStart();
            } else {
                final String configLaunchUrl = this.getConfigLaunchUrl();
                if (!this.pluginDestroyed) {
                    call.resolve();
                    getActivity().runOnUiThread(new Runnable() {
                        @Override
                        public void run() {
                            navigateToURL(configLaunchUrl);
                        }
                    });
                }
            }
        } catch (Exception e) {
            call.reject("An error occurred while restarting the application." + e.getMessage());
        }
    }

    private void markUpdate() {
    /* this flag will clear when reloading the plugin */
        this.didUpdate = true;
        this.codePushPackageManager.markInstallNeedsConfirmation();
    }

    private void cleanOldPackageSilently() {
        try {
            this.codePushPackageManager.cleanOldPackage();
        } catch (Exception e) {
            /* silently fail if there was an error during cleanup */
            Utilities.logException(e);
        }
    }

    private boolean clearDeploymentsIfBinaryUpdated() {
        /* check if we have a deployed package already */
        CodePushPackageMetadata deployedPackageMetadata = this.codePushPackageManager.getCurrentPackageMetadata();
        if (deployedPackageMetadata != null) {
            String deployedPackageTimeStamp = deployedPackageMetadata.nativeBuildTime;
            long nativeBuildTime = Utilities.getApkBuildTime(this.bridge.getContext());

            String deployedPackageVersion = deployedPackageMetadata.appVersion;
            String applicationVersion = null;
            try {
                applicationVersion = Utilities.getAppVersionName(this.bridge.getContext());
            } catch (PackageManager.NameNotFoundException e) {
                e.printStackTrace();
            }

            if (nativeBuildTime != -1 && applicationVersion != null) {
                String currentAppTimeStamp = String.valueOf(nativeBuildTime);
                if (!currentAppTimeStamp.equals(deployedPackageTimeStamp) ||
                        !(applicationVersion.equals(deployedPackageVersion))) {
                    if (!this.codePushPackageManager.cleanDeployments()) return false;
                    this.codePushPackageManager.clearFailedUpdates();
                    this.codePushPackageManager.clearPendingInstall();
                    this.codePushPackageManager.clearInstallNeedsConfirmation();
                    this.codePushPackageManager.clearBinaryFirstRunFlag();
                }
            }
        }
        return true;
    }

    private void navigateToLocalDeploymentIfExists() {
        CodePushPackageMetadata deployedPackageMetadata = this.codePushPackageManager.getCurrentPackageMetadata();
        if (deployedPackageMetadata != null && deployedPackageMetadata.localPath != null) {
            // UTSOURCE fix: stale CodePush metadata can point Capacitor's localhost server to a missing package.
            // Validate the start page before switching from bundled assets to the downloaded deployment.
            File startPage = this.getStartPageForPackage(deployedPackageMetadata.localPath);
            if (startPage == null) {
                if (codePushPackageManager.installNeedsConfirmation() && handleUnconfirmedInstall()) {
                    CodePushPackageMetadata previous = codePushPackageManager.getCurrentPackageMetadata();
                    if (previous != null && getStartPageForPackage(previous.localPath) != null) {
                        showDeployment(previous.localPath);
                        return;
                    }
                }
                Utilities.logMessage("CodePush deployment is invalid, falling back to bundled assets: " + deployedPackageMetadata.localPath);
                activationFailed = !this.codePushPackageManager.cleanDeployments();
                bridge.setServerAssetPath("public");
                this.codePushPackageManager.clearFailedUpdates();
                this.codePushPackageManager.clearPendingInstall();
                this.codePushPackageManager.clearInstallNeedsConfirmation();
                this.codePushPackageManager.clearBinaryFirstRunFlag();
                return;
            }
            showDeployment(deployedPackageMetadata.localPath);
        }
    }

    @PluginMethod()
    public void preInstall(PluginCall call) {
        /* check if package is valid */
        try {
            // TODO: fix client side
            final String startLocation = call.getString("startLocation");
            File startPage = this.getStartPageForPackage(startLocation);
            if (startPage != null) {
                /* start page exists */
                call.resolve();
            } else {
                call.reject("Could not get the package start page");
            }
        } catch (Exception e) {
            call.reject("Could not get the package start page");
        }
    }

    @PluginMethod()
    public void getAppVersion(PluginCall call) {
        try {
            String appVersionName = Utilities.getAppVersionName(this.bridge.getContext());
            call.resolve(jsObjectValue(appVersionName));
        } catch (PackageManager.NameNotFoundException e) {
            call.reject("Cannot get application version.");
        }
    }

    @PluginMethod()
    public void getNativeBuildTime(PluginCall call) {
        long millis = Utilities.getApkBuildTime(this.bridge.getContext());
        if (millis == -1) {
            call.reject("Could not get the application buildstamp.");
        } else {
            String result = String.valueOf(millis);
            call.resolve(jsObjectValue(result));
        }
    }

    private void returnStringPreference(String preferenceName, PluginCall call) {
        String result = getConfig().getString(preferenceName);
        if (result != null) {
            call.resolve(jsObjectValue(result));
        } else {
            call.reject("Could not get preference: " + preferenceName);
        }
    }

    private boolean handleUnconfirmedInstall() {
        if (this.codePushPackageManager.installNeedsConfirmation()) {
            /* save status for later reporting */
            CodePushPackageMetadata currentMetadata = this.codePushPackageManager.getCurrentPackageMetadata();
            try {
                codePushPackageManager.revertToPreviousVersion();
            } catch (Exception e) {
                Utilities.logException(e);
                return false;
            }
            if (currentMetadata != null) {
                rollbackStatusReport = new StatusReport(ReportingStatus.UPDATE_ROLLED_BACK, currentMetadata.label, currentMetadata.appVersion, currentMetadata.deploymentKey);
                codePushReportingManager.saveFailedReport(rollbackStatusReport);
            }
        }
        return true;
    }

    private void navigateToURL(final String url) {
        if (url != null) {
            CodePush.ShouldClearHistoryOnLoad = true;
            bridge.getActivity().runOnUiThread(new Runnable() {
              @Override
              public void run() {
                bridge.getLocalServer().hostFiles(url);
              }
            });
        }
    }

    private File getStartPageForPackage(String packageLocation) {
        if (packageLocation != null) {
            File startPage = new File(this.bridge.getContext().getFilesDir() + "/" + packageLocation, "public/index.html");
            if (startPage.isFile()) {
                return startPage;
            }
        }

        return null;
    }

    private String getBasePathForPackage(String packageLocation) {
        if (packageLocation != null) {
            return new File(this.bridge.getContext().getFilesDir() + "/" + packageLocation, "public").toString();
        }

        return null;
    }

    private String getStartPageURLForPackage(String packageLocation) throws MalformedURLException {
        String result = null;
        File startPageFile = getStartPageForPackage(packageLocation);
        if (startPageFile != null) {
            result = startPageFile.toURI().toURL().toString();
        }

        return result;
    }

    private String getConfigLaunchUrl() {
        // TODO: implement me
        return "https://localhost";
    }

    /**
     * Called when the system is about to start resuming a previous activity.
     */
    @Override
    public void handleOnPause() {
        lastPausedTimeMs = new Date().getTime();
    }

    /**
     * Called when the activity will start interacting with the user.
     */
    @Override
    public void handleOnResume() {
        this.pluginDestroyed = false;
    }

    /**
     * Called when the activity is becoming visible to the user.
     */
    @Override
    public void handleOnStart() {
        if (!clearDeploymentsIfBinaryUpdated()) {
            activationFailed = true;
            bridge.setServerAssetPath("public");
            return;
        }
        if (!didStartApp) {
            /* The application was just started. */
            didStartApp = true;
            codePushPackageManager.pruneUnreferencedVersions();
            InstallOptions pendingInstall = this.codePushPackageManager.getPendingInstall();

            /* Revert to the previous version if the install is not confirmed and no update is pending. */
            activationFailed = !(pendingInstall == null ? handleUnconfirmedInstall() : activatePending());
            if (activationFailed || (rollbackStatusReport != null && codePushPackageManager.getCurrentPackageMetadata() == null)) {
                bridge.setServerAssetPath("public");
            } else {
                navigateToLocalDeploymentIfExists();
            }
        } else {
            /* The application was resumed from the background. */
            /* Handle ON_NEXT_RESUME pending installations. */
            InstallOptions pendingInstall = this.codePushPackageManager.getPendingInstall();
            long durationInBackground = (new Date().getTime() - lastPausedTimeMs) / 1000;
            if (pendingInstall != null && InstallMode.ON_NEXT_RESUME.equals(pendingInstall.installMode) && durationInBackground >= pendingInstall.minimumBackgroundDuration) {
                activationFailed = !activatePending();
                if (!activationFailed) navigateToLocalDeploymentIfExists();
            } else if (codePushReportingManager.hasFailedReport()) {
                codePushReportingManager.flush(bridge.getWebView());
            }
        }
    }

    private boolean activatePending() {
        try {
            codePushPackageManager.transition(false);
            didUpdate = true;
            return true;
        } catch (Exception e) {
            Utilities.logException(e);
            return false;
        }
    }

    /**
     * The final call you receive before your activity is destroyed.
     */
    // TODO: capacitor doesn't seem to have this hook
    public void onDestroy() {
        this.pluginDestroyed = true;
    }


    public Object onMessage(String id, Object data) {
        // TODO: capacitor doesn't seem to have this hook
        if ("onPageFinished".equals(id)) {
            if (CodePush.ShouldClearHistoryOnLoad) {
                CodePush.ShouldClearHistoryOnLoad = false;
                WebView webView = this.bridge.getWebView();
                if (webView != null) {
                    webView.clearHistory();
                }
            }
        }

        return null;
    }
}
