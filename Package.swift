// swift-tools-version: 6.0
import Foundation
import PackageDescription

// A version tag resolves to the prebuilt XCFrameworks from that tag's GitHub release;
// `main` always builds from source. The release workflow fills this in on the tagged
// commit only, so it stays `nil` on every branch.
// Set PV_BUILD_FROM_SOURCE=1 to build a tagged version from source instead.
let binaryRelease: (version: String, checksums: [String: String])? = ("0.1.11", ["EmulatorContentClient": "2d2f3a3f4e40a78db8a5092af248259077f3e8ba2d9ce113d0ef935bc9dc1a62", "RomMClient": "f95669c9fcd733a8a02254db3beb206737a3a4ada392ea88c2498c76d936d557"])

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
