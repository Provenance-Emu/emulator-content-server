// swift-tools-version: 6.0
import Foundation
import PackageDescription

// A version tag resolves to the prebuilt XCFrameworks from that tag's GitHub release;
// `main` always builds from source. The release workflow fills this in on the tagged
// commit only, so it stays `nil` on every branch.
// Set PV_BUILD_FROM_SOURCE=1 to build a tagged version from source instead.
let binaryRelease: (version: String, checksums: [String: String])? = ("0.1.10", ["EmulatorContentClient": "c4f614af5f84539518732d1c68e1e0ba14f1330ee0d95b3c78d415b207608d3d", "RomMClient": "9d25fb82048f21b4e60bcf64942741b8a7301d5200dcf2b9cbbf337b89bb0f24"])

let environment = ProcessInfo.processInfo.environment
let buildFromSource = binaryRelease == nil || environment["PV_BUILD_FROM_SOURCE"] != nil
// The release workflow builds the frameworks it publishes from dynamic products, one
// module at a time, and names the ones already built so later modules link them
// instead of compiling them in again.
let buildingRelease = environment["PV_XCFRAMEWORK_BUILD"] != nil
let libraryType: Product.Library.LibraryType? = buildingRelease ? .dynamic : nil
let prebuilt = Set((environment["PV_XCFRAMEWORK_PREBUILT"] ?? "").split(separator: " ").map(String.init))

let module: (Target) -> Target = { source in
    prebuilt.contains(source.name)
        ? .binaryTarget(name: source.name, path: ".xcframework-build/\(source.name).xcframework")
        : source
}
// A product made only of a prebuilt framework cannot ask for a linkage type.
let libraryTypeFor: (String) -> Product.Library.LibraryType? = { module in
    prebuilt.contains(module) ? nil : libraryType
}

let clientModules = ["EmulatorContentClient", "RomMClient"]
let clientPaths = ["EmulatorContentClient": "clients/swift", "RomMClient": "clients/romm-swift"]
if !buildFromSource, let release = binaryRelease {
    precondition(Set(release.checksums.keys) == Set(clientPaths.keys), "Incomplete Swift client binary release")
}

let package = Package(
    name: "EmulatorContentClient",
    platforms: [.iOS(.v17), .tvOS(.v17), .macOS(.v14), .macCatalyst(.v17), .watchOS(.v10), .visionOS(.v1)],
    products: clientModules.map { name in
        .library(name: name, type: buildFromSource ? libraryTypeFor(name) : nil, targets: [name])
    },
    targets: clientModules.flatMap { name -> [Target] in
        if !buildFromSource, let release = binaryRelease, let checksum = release.checksums[name] {
            return [.binaryTarget(
                name: name,
                url: "https://github.com/Provenance-Emu/emulator-content-server/releases/download/\(release.version)/\(name).xcframework.zip",
                checksum: checksum
            )]
        }
        let root = clientPaths[name]!
        let source = module(.target(name: name, path: "\(root)/Sources/\(name)"))
        if buildingRelease { return [source] }
        return [source, .testTarget(name: "\(name)Tests", dependencies: [.byName(name: name)], path: "\(root)/Tests/\(name)Tests")]
    }
)
