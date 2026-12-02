package com.microsoft.capacitor;

import android.content.ContextWrapper;
import java.io.File;
import java.io.IOException;
import java.net.URL;
import java.nio.file.Files;
import java.util.Arrays;

/** Runs against the plugin classes on Android using a private fixture directory. */
public class NativeRecoveryProbe {
    static void check(boolean ok, String message) {
        if (!ok) throw new AssertionError(message);
    }

    static CodePushPackageManager open(File root) {
        ContextWrapper context = new ContextWrapper(null) {
            @Override public File getFilesDir() { return root; }
        };
        return new CodePushPackageManager(context, new CodePushPreferences(context) {
            @Override public InstallOptions getPendingInstall() { return null; }
            @Override public boolean installNeedsConfirmation() { return false; }
            @Override public void clearPendingInstall() {}
            @Override public void clearInstallNeedsConfirmation() {}
            @Override public void saveFailedUpdate(String ignored) {}
        });
    }

    static String metadata(String name) {
        return "{\"label\":\"" + name + "\",\"localPath\":\"codepush/deploy/versions/" + name + "\"}";
    }

    static void activation(File root) throws Exception {
        new File(root, "codepush").mkdirs();
        InstallOptions now = new InstallOptions(InstallMode.IMMEDIATE, 0);
        CodePushPackageManager m = open(root);
        m.installManifest(metadata("first"), now);
        check(open(root).installNeedsConfirmation(), "cold immediate state");
        open(root).revertToPreviousVersion();
        check(m.getCurrentPackageMetadata() == null, "first update rollback");
        m.installManifest(metadata("stable"), now);
        m.transition(true);
        check(!open(root).installNeedsConfirmation(), "confirmed state");
        m.installManifest(metadata("next"), new InstallOptions(InstallMode.ON_NEXT_RESTART, 0));
        check(open(root).getPendingInstall().installMode == InstallMode.ON_NEXT_RESTART, "restart mode");
        m.installManifest(metadata("candidate"), new InstallOptions(InstallMode.ON_NEXT_RESUME, 12));
        check(open(root).getPendingInstall().minimumBackgroundDuration == 12, "resume delay");
        m.transition(false);
        check(open(root).installNeedsConfirmation() && open(root).getPendingInstall() == null, "activated deferred update");
        File old = new File(root, "codepush/oldPackage.json");
        byte[] stable = Files.readAllBytes(old.toPath());
        Files.write(old.toPath(), "{}".getBytes("UTF-8"));
        try {
            m.revertToPreviousVersion();
            throw new AssertionError("rollback accepted broken metadata");
        } catch (IOException expected) {}
        check(open(root).installNeedsConfirmation() && "candidate".equals(m.getCurrentPackageMetadata().label), "retry state");
        Files.write(old.toPath(), stable);
        open(root).revertToPreviousVersion();
        check("stable".equals(m.getCurrentPackageMetadata().label) && !m.installNeedsConfirmation(), "restore confirmed backup");
        System.out.println("PASS native installation and rollback");
    }

    public static void main(String[] args) throws Exception {
        File root = new File(args[0]);
        File safe = Utilities.zipDestination(root, "public/index.html");
        check(safe.getParentFile().getParentFile().equals(root.getCanonicalFile()), "nested archive entry");
        for (String name : new String[]{"..", "/", ".", "C:"}) {
            try { Utilities.zipDestination(root, name); throw new AssertionError("invalid entry accepted"); }
            catch (IOException expectedRejection) { }
        }
        System.out.println("PASS archive entry containment");
        activation(root);
        byte[] expected = new byte[65536];
        for (int i = 0; i < expected.length; i++) expected[i] = (byte)(i % 251);
        for (String scenario : new String[]{"resume", "ignore", "changed", "invalid", "unsatisfiable"}) {
            File archive = new File(root, scenario + ".zip");
            URL url = new URL(args[1] + "/" + scenario);
            boolean complete = false;
            for (int attempt = 0; attempt < 3; attempt++) {
                try {
                    new UpdateDownload().download(url, archive, null);
                    complete = true;
                    break;
                } catch (IOException err) {
                    check(!archive.exists(), "incomplete archive exposed");
                }
            }
            check(complete && Arrays.equals(expected, Files.readAllBytes(archive.toPath())), scenario);
            System.out.println("PASS " + scenario);
        }
        File archive = new File(root, "cancelled.zip");
        URL cancel = new URL(args[1] + "/cancelled");
        try {
            new UpdateDownload().download(cancel, archive, null);
            throw new AssertionError("expected interrupted transfer");
        } catch (IOException expectedFailure) {}
        UpdateDownload.discardPartial(cancel, root);
        new UpdateDownload().download(cancel, archive, null);
        check(Arrays.equals(expected, Files.readAllBytes(archive.toPath())), "cancelled retry");
        System.out.println("PASS discard cancelled partial");
        System.exit(0);
    }
}
