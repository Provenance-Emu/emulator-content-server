import XCTest
@testable import EmulatorContentClient

final class ContentServerHTTPSTests: XCTestCase {
    func testBonjourRequiresTrustedMatchingEndpoint() async {
        let origin = URL(string: "http://studio.local:8473")!
        let id = UUID()
        let body = Data(#"{"protocol":{"major":1},"serverId":"\#(id)"}"#.utf8)
        let selected = await ContentServerHTTPS.resolve(origin, id: id, https: "8443", httpsHost: "192.168.1.156") { url in
            XCTAssertEqual(url.scheme, "https")
            if url.host == "studio.local" { throw URLError(.serverCertificateUntrusted) }
            return body
        }
        XCTAssertEqual(selected.absoluteString, "https://192.168.1.156:8443")
        let mismatch = await ContentServerHTTPS.resolve(origin, id: UUID(), https: "8443") { _ in body }
        XCTAssertEqual(mismatch, origin)
        let untrusted = await ContentServerHTTPS.resolve(origin, id: id, https: "8443") { _ in
            throw URLError(.serverCertificateUntrusted)
        }
        XCTAssertEqual(untrusted, origin)
    }

    func testExistingAddressNeverChangesHost() async {
        let origin = URL(string: "http://studio.local:8473")!
        let legacy = Data(#"{"protocol":{"major":1},"secureAccess":{"port":8443,"names":["other.local"],"fingerprint":"same"}}"#.utf8)
        let result = await ContentServerHTTPS.resolve(origin) { url in
            XCTAssertEqual(url.host, origin.host)
            return legacy
        }
        XCTAssertEqual(result.absoluteString, "https://studio.local:8443")
        let unchanged = await ContentServerHTTPS.resolve(result) { _ in XCTFail(); return Data() }
        XCTAssertEqual(unchanged, result)
        let failed = await ContentServerHTTPS.resolve(origin) { url in
            if url.scheme == "https" { throw URLError(.serverCertificateUntrusted) }
            return legacy
        }
        XCTAssertEqual(failed, origin)
    }

    func testSavedOriginComparesIdentityAndLegacyDiscoveryRequiresSameListener() async {
        let origin = URL(string: "http://studio.local:8473")!
        let id = UUID()
        let plain = Data(#"{"protocol":{"major":1},"serverId":"\#(id)","secureAccess":{"port":8443,"fingerprint":"a"}}"#.utf8)
        let matching = await ContentServerHTTPS.resolve(origin) { _ in plain }
        XCTAssertEqual(matching.absoluteString, "https://studio.local:8443")
        let mismatch = await ContentServerHTTPS.resolve(origin) { url in
            if url == origin { return plain }
            return Data(#"{"protocol":{"major":1},"serverId":"\#(UUID())"}"#.utf8)
        }
        XCTAssertEqual(mismatch, origin)
        let legacy = await ContentServerHTTPS.resolve(origin, id: id, https: "8443") { url in
            let fingerprint = url == origin ? "a" : "b"
            return Data(#"{"protocol":{"major":1},"secureAccess":{"port":8443,"fingerprint":"\#(fingerprint)"}}"#.utf8)
        }
        XCTAssertEqual(legacy, origin)
    }

    func testInvalidHintsAndIncompatibleProtocol() async {
        let origin = URL(string: "http://studio.local:8473")!
        for value in ["", "65536", "0", "+443", "80/path"] {
            let result = await ContentServerHTTPS.resolve(origin, id: UUID(), https: value) { _ in XCTFail(); return Data() }
            XCTAssertEqual(result, origin)
        }
        let id = UUID()
        let result = await ContentServerHTTPS.resolve(origin, id: id, https: "443", httpsHost: "user@evil.local") { url in
            XCTAssertEqual(url.absoluteString, "https://studio.local")
            return Data(#"{"protocol":{"major":2},"serverId":"\#(id)"}"#.utf8)
        }
        XCTAssertEqual(result, origin)
    }
}
