import Foundation

/// A way to perform one HTTP request. Production uses `URLSession`; tests supply a scripted one.
public protocol ContentTransport: Sendable {
    func data(for request: URLRequest) async throws -> (Data, HTTPURLResponse)
}

/// One `URLSession` for the library, available on iOS and tvOS.
///
/// It waits for the network instead of failing at once, opens up to six connections to the
/// server, and keeps answers the server marks as unchanging (covers requested with their
/// `version`) on disk, so a cover is read once per device.
public struct URLSessionTransport: ContentTransport {
    /// Shared so every engine uses the same connections and the same cache.
    public static let session: URLSession = {
        let configuration = URLSessionConfiguration.default
        configuration.waitsForConnectivity = true
        configuration.httpMaximumConnectionsPerHost = 6
        configuration.urlCache = URLCache(
            memoryCapacity: 16 * 1024 * 1024, diskCapacity: 256 * 1024 * 1024)
        return URLSession(configuration: configuration)
    }()

    /// Drops every kept answer. Call it when the person signs out or the app switches to
    /// another account, so nothing read under one account is shown under another.
    public static func forgetKeptAnswers() {
        session.configuration.urlCache?.removeAllCachedResponses()
    }

    public init() {}

    public func data(for request: URLRequest) async throws -> (Data, HTTPURLResponse) {
        let (data, response) = try await Self.session.data(for: request)
        guard let http = response as? HTTPURLResponse else {
            throw SyncFailure(status: 0, message: "The server did not answer over HTTP")
        }
        return (data, http)
    }
}

/// A request the server refused. The token is never part of the message.
public struct SyncFailure: Error, Equatable, Sendable {
    public let status: Int
    public let message: String

    public init(status: Int, message: String) {
        self.status = status
        self.message = message
    }
}

/// App-neutral calls for the change feed, save uploads, conflict adoption, and resumable downloads.
///
/// Bytes stay with the caller. This type builds the request and reads the JSON, and a download body is
/// left on the response the caller opens, so the same code serves a phone and a television.
public struct ContentSync: Sendable {
    private let baseURL: URL
    private let token: String
    private let transport: any ContentTransport

    public init(baseURL: URL, token: String, transport: any ContentTransport = URLSessionTransport()) {
        self.baseURL = baseURL
        self.token = token
        self.transport = transport
    }

    /// One page of the feed. `excludeOwnDevice` omits the changes this device token caused.
    public func changes(cursor: String, limit: Int? = nil, excludeOwnDevice: Bool = false) async throws -> ChangeList {
        let request = SyncRequests.changes(
            baseURL: baseURL,
            token: token,
            cursor: cursor,
            limit: limit,
            excludeOwnDevice: excludeOwnDevice
        )
        return try await send(request)
    }

    /// Pages from `cursor` until a page adds nothing, which is how a client catches up.
    public func changePages(from cursor: String, limit: Int? = nil, excludeOwnDevice: Bool = false) -> AsyncThrowingStream<ChangeList, Error> {
        AsyncThrowingStream { continuation in
            let task = Task {
                var cursor = cursor
                do {
                    while !Task.isCancelled {
                        let page = try await changes(cursor: cursor, limit: limit, excludeOwnDevice: excludeOwnDevice)
                        continuation.yield(page)
                        if page.changes.isEmpty || page.nextCursor == cursor {
                            continuation.finish()
                            return
                        }
                        cursor = page.nextCursor
                    }
                    continuation.finish()
                } catch {
                    continuation.finish(throwing: error)
                }
            }
            continuation.onTermination = { _ in task.cancel() }
        }
    }

    /// Makes a conflict copy the live save. The bytes it replaces stay on the server.
    public func adopt(assetId: String) async throws -> Asset {
        try await send(SyncRequests.adopt(baseURL: baseURL, token: token, assetId: assetId))
    }

    /// Starts an upload in a library. Reuse the key when retrying the same creation request.
    public func createUpload(libraryId: String, idempotencyKey: String? = nil) async throws -> UploadSession {
        let request = try SyncRequests.jsonUpload(
            baseURL: baseURL, token: token, path: "/api/v1/uploads",
            body: ["libraryId": libraryId], idempotencyKey: idempotencyKey
        )
        return try await send(request)
    }

    /// Writes a nonempty chunk at the server's committed offset.
    public func uploadChunk(uploadId: String, bytes: Data, offset: Int64, totalBytes: Int64) async throws {
        let byteCount = Int64(bytes.count)
        guard offset >= 0, offset <= totalBytes, byteCount > 0, byteCount <= totalBytes - offset else {
            throw SyncFailure(status: 0, message: "Invalid upload chunk range")
        }
        var request = SyncRequests.authorized(
            baseURL: baseURL, token: token, path: "/api/v1/uploads/\(uploadId)/content"
        )
        request.httpMethod = "PUT"
        request.httpBody = bytes
        request.setValue("application/octet-stream", forHTTPHeaderField: "Content-Type")
        request.setValue("bytes \(offset)-\(offset + byteCount - 1)/\(totalBytes)", forHTTPHeaderField: "Content-Range")
        _ = try await responseBody(for: request)
    }

    /// Lists the item's files and returns the item revision used to complete an upload.
    public func manifest(itemId: String) async throws -> Manifest {
        try await send(SyncRequests.authorized(baseURL: baseURL, token: token, path: "/api/v1/items/\(itemId)/manifest"))
    }

    /// Commits using the last item revision the caller observed in this server's manifest.
    /// The returned asset can be a conflict copy. Reuse the key and metadata when retrying.
    public func completeUpload(uploadId: String, metadata: UploadComplete, idempotencyKey: String? = nil) async throws -> Asset {
        let request = try SyncRequests.jsonUpload(
            baseURL: baseURL, token: token, path: "/api/v1/uploads/\(uploadId)/complete",
            body: metadata, idempotencyKey: idempotencyKey
        )
        return try await send(request)
    }

    /// The offset the server has committed for an upload, which is where a retry continues.
    public func receivedOffset(uploadId: String) async throws -> Int64 {
        let session: UploadSession = try await send(
            SyncRequests.upload(baseURL: baseURL, token: token, uploadId: uploadId)
        )
        return session.received
    }

    /// The request for an asset from `localBytes` onward. The caller reads the body.
    ///
    /// Pass the asset's SHA-256 as `version` for bytes worth keeping, such as a cover: the
    /// server then marks the answer as unchanging and the session's cache holds it.
    public func contentRequest(
        assetId: String, localBytes: Int64, etag: String?, version: String? = nil
    ) -> URLRequest {
        SyncRequests.content(
            baseURL: baseURL,
            token: token,
            assetId: assetId,
            localBytes: localBytes,
            etag: etag,
            version: version
        )
    }

    /// The request for the saved front cover of a game kept in a server folder. `version` is
    /// the `artworkVersion` from the listing that named the cover.
    public func artworkRequest(sourceId: String, version: String? = nil, width: Int? = nil) -> URLRequest {
        SyncRequests.artwork(baseURL: baseURL, token: token, sourceId: sourceId, version: version, width: width)
    }

    /// Pass the version of the same account and query. A nil result keeps the prior snapshot.
    public func browseSnapshot(libraryId: String, category: String = "games", search: String? = nil,
                               systemIds: [String] = [], rootId: String? = nil, sort: String? = nil,
                               version: String? = nil) async throws -> LibrarySnapshot? {
        var parts = URLComponents()
        var fields = [URLQueryItem(name: "libraryId", value: libraryId),
                      URLQueryItem(name: "category", value: category),
                      URLQueryItem(name: "indexed", value: "true")]
        if let search { fields.append(URLQueryItem(name: "search", value: search)) }
        if let rootId { fields.append(URLQueryItem(name: "rootId", value: rootId)) }
        if let sort { fields.append(URLQueryItem(name: "sort", value: sort)) }
        if !systemIds.isEmpty { fields.append(URLQueryItem(name: "systemIds", value: systemIds.joined(separator: ","))) }
        parts.queryItems = fields
        let query = (parts.percentEncodedQuery ?? "").replacingOccurrences(of: "+", with: "%2B")
        var request = SyncRequests.authorized(baseURL: baseURL, token: token, path: "/api/v1/browse/snapshot?\(query)")
        if let version, version.count == 32, version.allSatisfy(\.isHexDigit) {
            request.setValue("W/\"\(version)\"", forHTTPHeaderField: "If-None-Match")
        }
        let (data, response) = try await transport.data(for: request)
        if response.statusCode == 304, request.value(forHTTPHeaderField: "If-None-Match") != nil { return nil }
        guard response.statusCode == 200 else { throw SyncFailure(status: response.statusCode, message: "Library request failed") }
        let result = try JSONDecoder().decode(LibrarySnapshot.self, from: data)
        guard result.libraryId == libraryId, result.category == category, result.itemCount == result.items.count else {
            throw SyncFailure(status: 0, message: "Unexpected library snapshot")
        }
        return result
    }

    public func renameItem(id: String, title: String, baseRevision: Int) async throws -> Item {
        guard !id.isEmpty, id.allSatisfy({ $0.isLetter || $0.isNumber || $0 == "-" || $0 == "_" }) else {
            throw SyncFailure(status: 0, message: "Invalid item identifier")
        }
        var request = SyncRequests.authorized(baseURL: baseURL, token: token, path: "/api/v1/items/\(id)")
        request.httpMethod = "PATCH"
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.setValue("\"rev-\(baseRevision)\"", forHTTPHeaderField: "If-Match")
        request.httpBody = try JSONEncoder().encode(["title": title])
        return try await send(request)
    }

    /// Reopen after EOF with the last applied cursor. Slow consumers must also resume.
    public func streamChanges(from cursor: String = "now", excludeOwnDevice: Bool = false,
                              session: URLSession = URLSessionTransport.session) -> AsyncThrowingStream<ChangeList, Error> {
        AsyncThrowingStream(bufferingPolicy: .bufferingOldest(8)) { continuation in
            let task = Task {
                do {
                    var previous = Int(cursor)
                    guard cursor == "now" || (previous ?? -1) >= 0 else { throw URLError(.badURL) }
                    let path = "/api/v1/changes/stream?cursor=\(previous.map(String.init) ?? "now")"
                    var request = SyncRequests.authorized(baseURL: baseURL, token: token,
                        path: path + (excludeOwnDevice ? "&excludeOwnDevice=1" : ""))
                    request.setValue("application/x-ndjson", forHTTPHeaderField: "Accept")
                    let (bytes, response) = try await session.bytes(for: request)
                    guard let http = response as? HTTPURLResponse, http.statusCode == 200 else {
                        throw SyncFailure(status: (response as? HTTPURLResponse)?.statusCode ?? 0, message: "Change stream unavailable")
                    }
                    for try await line in bytes.lines {
                        try Task.checkCancellation()
                        guard line.utf8.count <= 1048576 else { throw URLError(.badServerResponse) }
                        let page = try JSONDecoder().decode(ChangeList.self, from: Data(line.utf8))
                        for row in page.changes {
                            guard row.cursor > (previous ?? 0) else { throw URLError(.badServerResponse) }
                            previous = row.cursor
                        }
                        guard let next = Int(page.nextCursor), next >= 0, previous == nil || previous == next,
                              page.changes.count <= 100 else { throw URLError(.badServerResponse) }
                        previous = next
                        guard case .enqueued = continuation.yield(page) else { throw URLError(.networkConnectionLost) }
                    }
                    continuation.finish()
                } catch { continuation.finish(throwing: error) }
            }
            continuation.onTermination = { _ in task.cancel() }
        }
    }

    private func send<T: Decodable>(_ request: URLRequest) async throws -> T {
        let data = try await responseBody(for: request)
        return try JSONDecoder().decode(T.self, from: data)
    }

    private func responseBody(for request: URLRequest) async throws -> Data {
        let (data, response) = try await transport.data(for: request)
        guard (200 ..< 300).contains(response.statusCode) else {
            let title = (try? JSONDecoder().decode(ProblemTitle.self, from: data))?.title
            throw SyncFailure(status: response.statusCode, message: title ?? "Content request failed")
        }
        return data
    }
}

/// Request shapes shared by the engine and its tests, so a header can be asserted without a server.
public enum SyncRequests {
    public static func changes(baseURL: URL, token: String, cursor: String, limit: Int?, excludeOwnDevice: Bool) -> URLRequest {
        var parts = ["cursor=\(cursor.addingPercentEncoding(withAllowedCharacters: .urlQueryAllowed) ?? cursor)"]
        if let limit {
            parts.append("limit=\(limit)")
        }
        if excludeOwnDevice {
            parts.append("excludeOwnDevice=1")
        }
        return authorized(baseURL: baseURL, token: token, path: "/api/v1/changes?\(parts.joined(separator: "&"))")
    }

    public static func adopt(baseURL: URL, token: String, assetId: String) -> URLRequest {
        var request = authorized(baseURL: baseURL, token: token, path: "/api/v1/files/\(assetId)/adopt")
        request.httpMethod = "POST"
        request.httpBody = Data("{}".utf8)
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        return request
    }

    public static func upload(baseURL: URL, token: String, uploadId: String) -> URLRequest {
        authorized(baseURL: baseURL, token: token, path: "/api/v1/uploads/\(uploadId)")
    }

    public static func content(
        baseURL: URL, token: String, assetId: String, localBytes: Int64, etag: String?,
        version: String? = nil
    ) -> URLRequest {
        var request = authorized(
            baseURL: baseURL, token: token,
            path: "/api/v1/files/\(assetId)/content\(versionQuery(version))")
        let plan = ResumePlan.plan(localBytes: localBytes, totalBytes: nil)
        if let range = plan.range {
            request.setValue(range, forHTTPHeaderField: "Range")
            if let etag {
                request.setValue(etag, forHTTPHeaderField: "If-Range")
            }
        }
        return request
    }

    public static func artwork(baseURL: URL, token: String, sourceId: String, version: String? = nil, width: Int? = nil) -> URLRequest {
        var query = versionQuery(version)
        if let width, [240, 480, 960].contains(width) {
            query += (query.isEmpty ? "?" : "&") + "width=\(width)"
        }
        return authorized(
            baseURL: baseURL, token: token,
            path: "/api/v1/sources/\(sourceId)/matches/selections/artwork/content\(query)")
    }

    /// The query that names the bytes expected. Anything that is not a SHA-256 is left out.
    private static func versionQuery(_ version: String?) -> String {
        guard let version, version.count == 64, version.allSatisfy(\.isHexDigit) else { return "" }
        return "?v=\(version.lowercased())"
    }

    fileprivate static func jsonUpload<Body: Encodable>(
        baseURL: URL, token: String, path: String, body: Body, idempotencyKey: String?
    ) throws -> URLRequest {
        var request = authorized(baseURL: baseURL, token: token, path: path)
        request.httpMethod = "POST"
        request.httpBody = try JSONEncoder().encode(body)
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.setValue(idempotencyKey, forHTTPHeaderField: "Idempotency-Key")
        return request
    }

    fileprivate static func authorized(baseURL: URL, token: String, path: String) -> URLRequest {
        let url = URL(string: path, relativeTo: baseURL) ?? baseURL
        var request = URLRequest(url: url)
        request.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")
        request.setValue("application/json", forHTTPHeaderField: "Accept")
        return request
    }
}

private struct ProblemTitle: Decodable {
    let title: String
}
