package com.microsoft.capacitor;

import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.util.concurrent.TimeUnit;

final class UpdateDownload {
    interface Progress {
        void report(long received, long total);
    }

    private volatile boolean cancelled;
    private volatile HttpURLConnection connection;

    void cancel() {
        cancelled = true;
        HttpURLConnection active = connection;
        if (active != null) active.disconnect();
    }

    void download(URL url, File destination, Progress progress) throws IOException {
        HttpURLConnection request = (HttpURLConnection) url.openConnection();
        connection = request;
        boolean complete = false;
        try {
            checkCancelled();
            request.setConnectTimeout(15000);
            request.setReadTimeout(60000);
            int status = request.getResponseCode();
            if (status < 200 || status >= 300) throw new IOException("HTTP " + status);

            long total = request.getContentLengthLong();
            try (InputStream in = request.getInputStream(); FileOutputStream out = new FileOutputStream(destination)) {
                byte[] buffer = new byte[32768];
                long received = 0;
                long lastReport = 0;
                int count;
                while ((count = in.read(buffer)) != -1) {
                    checkCancelled();
                    out.write(buffer, 0, count);
                    received += count;
                    long now = TimeUnit.NANOSECONDS.toMillis(System.nanoTime());
                    if (progress != null && now - lastReport >= 100) {
                        progress.report(received, Math.max(0, total));
                        lastReport = now;
                    }
                }
                checkCancelled();
                if (progress != null) progress.report(received, Math.max(0, total));
            }
            complete = true;
        } finally {
            connection = null;
            request.disconnect();
            if (!complete) destination.delete();
        }
    }

    private void checkCancelled() throws IOException {
        if (cancelled) throw new IOException("The update download was cancelled.");
    }
}
