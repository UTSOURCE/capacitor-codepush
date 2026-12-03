import Foundation
import ZIPFoundation

@objc public class ZipHelper: NSObject {
    @objc public static var readyScript: String? {
        #if SWIFT_PACKAGE
        let bundle: Bundle? = .module
        #else
        let bundle = [Bundle(for: ZipHelper.self), Bundle.main].compactMap {
            $0.url(forResource: "CodePushBridge", withExtension: "bundle").flatMap(Bundle.init(url:))
        }.first
        #endif
        guard let url = bundle?.url(forResource: "codepush-ready", withExtension: "js") else { return nil }
        return try? String(contentsOf: url, encoding: .utf8)
    }

    @objc(mergeIn:candidate:baseline:removed:error:)
    public static func merge(in data: URL, candidate: String, baseline: String?, removed: [String]) throws {
        let fm = FileManager.default
        let versions = data.appendingPathComponent("codepush/deploy/versions")
        let target = data.appendingPathComponent(candidate)
        let invalid = CocoaError(.fileWriteInvalidFileName)
        guard candidate.range(of: "^codepush/deploy/versions/[0-9a-f]{32}$", options: .regularExpression) != nil,
              versions.resolvingSymlinksInPath().standardizedFileURL.path == data.resolvingSymlinksInPath().appendingPathComponent("codepush/deploy/versions").standardizedFileURL.path,
              !fm.fileExists(atPath: target.path) else { throw invalid }
        for name in removed {
            let parts = name.components(separatedBy: "/")
            guard !name.contains("\\"), !name.contains(":"), !name.utf8.contains(0),
                  !parts.contains(where: { $0.isEmpty || $0 == "." || $0 == ".." }) else { throw invalid }
        }
        func copy(_ from: URL, _ to: URL, baseline: Bool) throws {
            let flags = try from.resourceValues(forKeys: [.isSymbolicLinkKey, .isDirectoryKey, .isRegularFileKey])
            guard flags.isSymbolicLink != true else { throw invalid }
            var targetIsDirectory: ObjCBool = false
            let exists = fm.fileExists(atPath: to.path, isDirectory: &targetIsDirectory)
            if exists && (flags.isDirectory != true || !targetIsDirectory.boolValue) {
                try fm.removeItem(at: to)
            }
            if flags.isDirectory == true {
                try fm.createDirectory(at: to, withIntermediateDirectories: true)
                for child in try fm.contentsOfDirectory(at: from, includingPropertiesForKeys: nil) {
                    if baseline && child.lastPathComponent == ".codepushrelease" { continue }
                    try copy(child, to.appendingPathComponent(child.lastPathComponent), baseline: baseline)
                }
            } else {
                guard flags.isRegularFile == true else { throw invalid }

                try fm.copyItem(at: from, to: to)
            }
        }
        var source = Bundle.main.bundleURL
        if let baseline {
            source = data.appendingPathComponent(baseline).resolvingSymlinksInPath().standardizedFileURL
            guard source.deletingLastPathComponent().path == versions.resolvingSymlinksInPath().standardizedFileURL.path else { throw invalid }
        }
        try fm.createDirectory(at: target, withIntermediateDirectories: false)
        let web = target.appendingPathComponent("public")
        try copy(source.appendingPathComponent("public"), web, baseline: true)

        for name in removed {
            let file = target.appendingPathComponent(name)
            guard file.resolvingSymlinksInPath().path.hasPrefix(target.resolvingSymlinksInPath().path + "/") else { throw invalid }
            var directory: ObjCBool = false
            if fm.fileExists(atPath: file.path, isDirectory: &directory), !directory.boolValue { try fm.removeItem(at: file) }
        }
        let delta = data.appendingPathComponent("codepush/download/unzipped/public")
        if fm.fileExists(atPath: delta.path) { try copy(delta, web, baseline: false) }
    }

    @objc(unzipAt:to:overwrite:error:)
    public static func unzip(
        at sourcePath: String,
        to destinationPath: String,
        overwrite: Bool,
        error errorPointer: NSErrorPointer
    ) -> Bool {
        let fileManager = FileManager.default
        let sourceURL = URL(fileURLWithPath: sourcePath)
        let destinationURL = URL(fileURLWithPath: destinationPath, isDirectory: true)

        do {
            if overwrite && fileManager.fileExists(atPath: destinationPath) {
                try fileManager.removeItem(at: destinationURL)
            }

            if !fileManager.fileExists(atPath: destinationPath) {
                try fileManager.createDirectory(
                    at: destinationURL,
                    withIntermediateDirectories: true,
                    attributes: nil
                )
            }

            let archive = try Archive(url: sourceURL, accessMode: .read)
            guard !archive.contains(where: { $0.type == .symlink }) else { throw CocoaError(.fileReadUnsupportedScheme) }
            try fileManager.unzipItem(at: sourceURL, to: destinationURL)
            return true
        } catch let unzipError as NSError {
            errorPointer?.pointee = unzipError
            NSLog("[ZipHelper] Unzip failed: %@", unzipError.localizedDescription)
            return false
        }
    }
}
