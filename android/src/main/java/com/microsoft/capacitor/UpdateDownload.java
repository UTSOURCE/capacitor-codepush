package com.microsoft.capacitor;

import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.StandardCopyOption;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.util.Set;
import java.util.concurrent.ConcurrentHashMap;
import java.util.regex.Matcher;
import java.util.regex.Pattern;
import java.util.concurrent.TimeUnit;

final class UpdateDownload {
    interface Progress {
        void report(long received, long total);
    }

    private volatile boolean cancelled;
    private volatile HttpURLConnection connection;
    private static final Set<File> activeParts = ConcurrentHashMap.newKeySet();
    private static final Pattern CONTENT_RANGE = Pattern.compile("bytes ([0-9]+)-([0-9]+)/([0-9]+)");

    private static String cacheKey(URL url) {
        try {
            byte[] digest = MessageDigest.getInstance("SHA-256").digest(url.toExternalForm().getBytes(StandardCharsets.UTF_8));
            StringBuilder key = new StringBuilder();
            for (byte value : digest) key.append(String.format(java.util.Locale.ROOT, "%02x", value));
            return key.toString();
        } catch (NoSuchAlgorithmException impossible) {
            throw new AssertionError(impossible);
        }
    }

    private static String validator(HttpURLConnection request) {
        String etag = request.getHeaderField("ETag");
        return etag != null && etag.startsWith("\"") ? etag : request.getHeaderField("Last-Modified");
    }

    static void discardPartial(URL url, File directory) {
        File part = new File(directory, cacheKey(url) + ".part");
        if (!activeParts.add(part)) return;
        try {
            new File(part.getPath() + ".validator").delete();
            part.delete();
        } finally {
            activeParts.remove(part);
        }
    }

    void cancel() {
        cancelled = true;
        HttpURLConnection active = connection;
        if (active != null) active.disconnect();
    }

    void download(URL url, File destination, Progress progress) throws IOException {
        File shared = new File(destination.getParentFile(), cacheKey(url) + ".part");
        boolean sharedOwner = activeParts.add(shared);
        File part = sharedOwner ? shared : new File(destination.getPath() + ".part");
        File tag = new File(part.getPath() + ".validator");
        try {
            transfer(url, destination, part, tag, progress);
        } finally {
            if (cancelled || !sharedOwner || !tag.isFile()) {
                part.delete();
                tag.delete();
            }
            if (sharedOwner) activeParts.remove(shared);
        }
    }

    private void transfer(URL url, File destination, File part, File tag, Progress progress) throws IOException {
        String saved = part.isFile() && tag.isFile() ? new String(Files.readAllBytes(tag.toPath()), StandardCharsets.UTF_8) : null;
        long offset = saved == null || saved.isEmpty() ? 0 : part.length();
        transfer(url, destination, part, tag, progress, saved, offset, 0);
    }

    private void transfer(URL url, File destination, File part, File tag, Progress progress, String saved, long offset, int redirects) throws IOException {
        HttpURLConnection request = (HttpURLConnection) url.openConnection();
        request.setInstanceFollowRedirects(false);
        connection = request;
        try {
            checkCancelled();
            request.setConnectTimeout(15000);
            request.setReadTimeout(60000);
            request.setRequestProperty("Accept-Encoding", "identity");
            if (offset > 0) {
                request.setRequestProperty("Range", "bytes=" + offset + "-");
                request.setRequestProperty("If-Range", saved);
            }
            int status = request.getResponseCode();
            if (status == 301 || status == 302 || status == 303 || status == 307 || status == 308) {
                String location = request.getHeaderField("Location");
                if (location == null || redirects >= 5) throw new IOException("Invalid download redirect.");
                URL next = new URL(url, location);
                if (!"https".equals(next.getProtocol())) throw new IOException("HTTPS redirect required.");
                request.disconnect();
                transfer(next, destination, part, tag, progress, saved, offset, redirects + 1);
                return;
            }
            long total = request.getContentLengthLong();
            if (status == 206) {
                Matcher range = CONTENT_RANGE.matcher(String.valueOf(request.getHeaderField("Content-Range")));
                boolean valid = offset > 0 && range.matches() && saved.equals(validator(request));
                try {
                    if (valid) {
                        long start = Long.parseLong(range.group(1));
                        long end = Long.parseLong(range.group(2));
                        long size = Long.parseLong(range.group(3));
                        valid = start == offset && end >= start && end == size - 1 && (total < 0 || total == size - start);
                        total = size;
                    }
                } catch (NumberFormatException outsideLongRange) {
                    valid = false;
                }
                if (!valid) {
                    Files.deleteIfExists(tag.toPath());
                    throw new IOException("Invalid update download range.");
                }
            } else if (status == 200) {
                // Invalidate the previous representation before truncating or changing its validator.
                Files.deleteIfExists(tag.toPath());
                Files.deleteIfExists(part.toPath());
                offset = 0;
                String value = validator(request);
                if (value != null) Files.write(tag.toPath(), value.getBytes(StandardCharsets.UTF_8));
            } else {
                if (status == 416 || status == 404 || status == 410) Files.deleteIfExists(tag.toPath());
                throw new IOException("HTTP " + status);
            }
            try (InputStream in = request.getInputStream(); FileOutputStream out = new FileOutputStream(part, offset > 0)) {
                byte[] buffer = new byte[32768];
                long received = offset;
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
                if (total >= 0 && received != total) throw new IOException("Incomplete update download.");
                if (progress != null) progress.report(received, Math.max(0, total));
            }
            Files.move(part.toPath(), destination.toPath(), StandardCopyOption.REPLACE_EXISTING);
            tag.delete();
        } finally {
            connection = null;
            request.disconnect();
        }
    }

    private void checkCancelled() throws IOException {
        if (cancelled) throw new IOException("The update download was cancelled.");
    }
}
