package com.microsoft.capacitor;

import android.app.Activity;
import android.content.Context;
import android.content.SharedPreferences;
import android.webkit.WebView;
import org.json.JSONArray;
import org.json.JSONObject;

/**
 * Handles the native -> JS reporting mechanism.
 */
public class CodePushReportingManager {

    private Activity cordovaActivity;
    private CodePushPreferences codePushPreferences;
    private final SharedPreferences pending;

    public CodePushReportingManager(Activity cordovaActivity, CodePushPreferences codePushPreferences) {
        this.cordovaActivity = cordovaActivity;
        pending = cordovaActivity.getSharedPreferences("CodePushReportQueue", Context.MODE_PRIVATE);
        StatusReport legacy = codePushPreferences.getFailedReport();
        if (legacy != null) { saveFailedReport(legacy); codePushPreferences.clearFailedReport(); }
        this.codePushPreferences = codePushPreferences;
    }

    /**
     * Invokes the window.codePush.reportStatus JS function for the given webView.
     */
    public void reportStatus(StatusReport statusReport, final WebView webView) {
        /* JS function to call: window.codePush.reportStatus(status: number, label: String, appVersion: String, currentDeploymentKey: String, previousLabelOrAppVersion?: string, previousDeploymentKey?: string) */
        if (statusReport == null || statusReport.deploymentKey == null || statusReport.deploymentKey.isEmpty()) {
            return;
        }

        saveFailedReport(statusReport);
        JSONArray args = new JSONArray().put(statusReport.status.getValue()).put(statusReport.label)
            .put(statusReport.appVersion).put(statusReport.deploymentKey)
            .put(statusReport.lastVersionLabelOrAppVersion == null ? codePushPreferences.getLastVersionLabelOrAppVersion() : statusReport.lastVersionLabelOrAppVersion)
            .put(statusReport.lastVersionDeploymentKey == null ? codePushPreferences.getLastVersionDeploymentKey() : statusReport.lastVersionDeploymentKey);
        String script = "window.codePush && window.codePush.reportStatus(..." + args + ".map(v => v == null ? undefined : v))";
        cordovaActivity.runOnUiThread(() -> webView.evaluateJavascript(script, null));
    }

    public boolean hasFailedReport() { return !pending.getAll().isEmpty(); }

    public void flush(WebView webView) {
        for (Object value : pending.getAll().values()) {
            try { reportStatus(StatusReport.deserialize((String)value), webView); }
            catch (Exception error) { Utilities.logException(error); }
        }
    }

    private String identity(StatusReport report) {
        return new JSONArray().put(report.status.getValue()).put(report.label).put(report.appVersion).put(report.deploymentKey).toString();
    }

    public void saveFailedReport(StatusReport report) {
        if (report != null && report.deploymentKey != null) pending.edit().putString(identity(report), report.serialize()).commit();
    }

    public void saveSuccessfulReport(StatusReport report) {
        if (report.status == ReportingStatus.STORE_VERSION || report.status == ReportingStatus.UPDATE_CONFIRMED)
            codePushPreferences.saveLastVersion(report.label == null ? report.appVersion : report.label, report.deploymentKey);
        pending.edit().remove(identity(report)).commit();
    }



}
