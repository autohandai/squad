// swift-tools-version: 6.0
import PackageDescription

// Share to Squad on the Mac (ADR-0323). SquadShareCore holds what can be
// tested without a share sheet: what was shared, the message it becomes, the
// bridge it goes to and the compose state. scripts/build-share-extension.mjs
// compiles it with Extension/ into `Squad Share.appex`, nested in
// `Autohand Squad.app/Contents/PlugIns/`; Harness/ is the local proof tool.
let package = Package(
    name: "SquadShare",
    platforms: [.macOS(.v13)],
    targets: [
        .target(name: "SquadShareCore"),
        .testTarget(name: "SquadShareCoreTests", dependencies: ["SquadShareCore"]),
    ]
)
