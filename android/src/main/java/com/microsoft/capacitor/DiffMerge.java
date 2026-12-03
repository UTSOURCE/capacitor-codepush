package com.microsoft.capacitor;

import android.content.res.AssetManager;

import java.io.IOException;
import java.io.InputStream;
import java.nio.file.Files;
import java.nio.file.LinkOption;
import java.nio.file.Path;
import java.nio.file.StandardCopyOption;
import org.json.JSONArray;
import org.json.JSONException;

final class DiffMerge {
    private static void overlay(Path source, Path target, boolean baseline) throws IOException {
        if (Files.isSymbolicLink(source) || Files.isSymbolicLink(target)) throw new IOException("Unexpected symbolic link.");
        boolean directory = Files.isDirectory(source);
        if (Files.exists(target, LinkOption.NOFOLLOW_LINKS) && directory != Files.isDirectory(target)) {
            Utilities.deleteEntryRecursively(target.toFile());
        }
        if (directory) {
            Files.createDirectories(target);
            try (java.nio.file.DirectoryStream<Path> entries = Files.newDirectoryStream(source)) {
                for (Path entry : entries) {
                    String name = entry.getFileName().toString();
                    if (baseline && name.equals(".codepushrelease")) continue;
                    overlay(entry, target.resolve(name), baseline);
                }
            }
        } else {
            Files.copy(source, target, StandardCopyOption.REPLACE_EXISTING);
        }
    }

    private static void copyAssets(AssetManager assets, Path target) throws IOException {
        // Use the same application asset manifest as getBinaryHash. Library-only bridge assets stay native.
        Files.createDirectory(target);
        try {
            String[] entries = Utilities.getAssetsList(assets, "public", java.util.Collections.singleton(".codepushrelease"));
            for (String name : entries) {
                if (!name.startsWith("public/")) continue;
                Path file = target.resolve(name.substring("public/".length()));
                Files.createDirectories(file.getParent());
                try (InputStream stream = assets.open(name)) { Files.copy(stream, file); }
            }
        } catch (ClassNotFoundException invalidManifest) {
            throw new IOException("Invalid binary asset manifest.", invalidManifest);
        }
    }

    static void prepare(Path data, AssetManager assets, String candidate, String baseline, JSONArray removed)
            throws IOException, JSONException {
        if (candidate == null || !candidate.matches("codepush/deploy/versions/[0-9a-f]{32}") || removed == null)
            throw new IOException("Invalid candidate.");
        Path target = data.resolve(candidate);
        Path versions = data.resolve("codepush/deploy/versions");
        Files.createDirectories(versions);
        if (!versions.toRealPath().equals(data.toRealPath().resolve("codepush/deploy/versions")))
            throw new IOException("Invalid deployment directory.");
        for (int i = 0; i < removed.length(); i++) {
            Object item = removed.get(i);
            if (!(item instanceof String)) throw new IOException("Invalid deletion list.");
            String name = (String) item;
            if (name.contains("\\") || name.contains(":")) throw new IOException("Invalid deletion path.");
            for (String segment : name.split("/", -1)) {
                if (segment.isEmpty() || segment.equals(".") || segment.equals("..")) throw new IOException("Invalid deletion path.");
            }
            target.resolve(name);
        }
        Files.createDirectory(target);
        if (baseline == null) {
            copyAssets(assets, target.resolve("public"));
        } else {
            Path source = data.resolve(baseline).toRealPath();
            if (!source.getParent().equals(versions.toRealPath()) || source.equals(target.toRealPath()))
                throw new IOException("Invalid baseline.");
            overlay(source.resolve("public"), target.resolve("public"), true);
        }

        for (int i = 0; i < removed.length(); i++) {
            Path file = target.resolve(removed.getString(i));
            if (!file.toFile().getCanonicalFile().toPath().startsWith(target.toRealPath()))
                throw new IOException("File outside candidate.");
            if (Files.isRegularFile(file, LinkOption.NOFOLLOW_LINKS)) Files.delete(file);
        }
        Path delta = data.resolve("codepush/download/unzipped/public");
        if (Files.exists(delta, LinkOption.NOFOLLOW_LINKS)) overlay(delta, target.resolve("public"), false);
    }
}
