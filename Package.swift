// swift-tools-version: 5.9
import PackageDescription

let package = Package(
    name: "CapCodepush",
    platforms: [.iOS(.v16)],
    products: [
        // Capacitor derives the SPM product name from the scoped npm package.
        .library(
            name: "UtsourceCapacitorCodepush",
            targets: ["CodePushPlugin"]),
        .library(
            name: "CapCodepush",
            targets: ["CodePushPlugin"])
    ],
    dependencies: [
        .package(url: "https://github.com/ionic-team/capacitor.git", from: "9.0.0"),
        .package(url: "https://github.com/weichsel/ZIPFoundation.git", .upToNextMinor(from: "0.9.21"))
    ],
    targets: [
        .target(
            name: "CodePushZipFoundation",
            dependencies: [
                .product(name: "ZIPFoundation", package: "ZIPFoundation")
            ],
            path: "ios/ZipFoundationSupport",
            resources: [.copy("Bridge/public/codepush-ready.js")]
        ),
        .target(
            name: "CodePushPlugin",
            dependencies: [
                .product(name: "Capacitor", package: "capacitor"),
                .product(name: "Cordova", package: "capacitor"),
                "CodePushZipFoundation"
            ],
            path: "ios/Plugin",
            publicHeadersPath: "include",
            cSettings: [
                .headerSearchPath("."),
                .headerSearchPath("Base64"),
                .headerSearchPath("JWT/Core/Algorithms/Base"),
                .headerSearchPath("JWT/Core/Algorithms/ESFamily"),
                .headerSearchPath("JWT/Core/Algorithms/HSFamily"),
                .headerSearchPath("JWT/Core/Algorithms/RSFamily"),
                .headerSearchPath("JWT/Core/Algorithms/RSFamily/RSKeys"),
                .headerSearchPath("JWT/Core/Algorithms/Holders"),
                .headerSearchPath("JWT/Core/ClaimSet"),
                .headerSearchPath("JWT/Core/Coding"),
                .headerSearchPath("JWT/Core/FrameworkSupplement"),
                .headerSearchPath("JWT/Core/Supplement")
            ],
            linkerSettings: [
                .linkedFramework("UIKit")
            ]
        )
    ]
)
