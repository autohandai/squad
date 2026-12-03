import Foundation

// MARK: Where the bridge is

/// Finds Squad's local bridge. The extension stores nothing: it reads the
/// web-server record Squad writes on every start (`~/.autohand/squad/
/// web-server.json`, read-only through one sandbox exception) and only ever
/// talks to a loopback address.
public enum BridgeLocator {
    public static let defaultOrigin = URL(string: "http://127.0.0.1:19821")!
    /// The record, relative to the person's real home (not the extension's container).
    public static let recordPath = ".autohand/squad/web-server.json"

    /// `override` is the `SquadBridgeURL` a development build bakes into the
    /// extension's Info.plist so it can reach a bridge on its own port; a
    /// release build has none. Anything that is not http on loopback is ignored.
    public static func origin(override: String?, record: Data?) -> URL {
        if let override, let url = loopback(URL(string: override)) { return url }
        if let record, let saved = try? JSONDecoder().decode(Record.self, from: record) {
            if let url = loopback(saved.url.flatMap(URL.init(string:))) { return url }
            if let port = saved.port, (1...65535).contains(port), isLoopback(saved.host ?? "127.0.0.1") {
                return URL(string: "http://127.0.0.1:\(port)")!
            }
        }
        return defaultOrigin
    }

    private struct Record: Decodable { let url: String?; let host: String?; let port: Int? }

    static func isLoopback(_ host: String) -> Bool { ["127.0.0.1", "localhost", "::1", "[::1]"].contains(host.lowercased()) }

    private static func loopback(_ url: URL?) -> URL? {
        guard let url, url.scheme?.lowercased() == "http", let host = url.host, isLoopback(host), url.user == nil else { return nil }
        var parts = URLComponents()
        parts.scheme = "http"; parts.host = host == "localhost" ? "127.0.0.1" : host; parts.port = url.port
        return parts.url
    }
}

// MARK: Who a share can go to

public struct ShareTarget: Codable, Hashable, Identifiable, Sendable {
    public enum Kind: String, Codable, Sendable { case member, group }
    public let kind: Kind
    public let targetID: String
    public let name: String
    /// A member's role, or how many members a group has.
    public let detail: String
    /// A bridge path (`/avatars/birds/…`) or a small `data:` picture.
    public let avatar: String?
    /// The member runs on another computer; a share can't start its work.
    public let remote: Bool

    public init(kind: Kind, targetID: String, name: String, detail: String = "", avatar: String? = nil, remote: Bool = false) {
        self.kind = kind; self.targetID = targetID; self.name = name; self.detail = detail; self.avatar = avatar; self.remote = remote
    }

    public var id: String { "\(kind.rawValue):\(targetID)" }

    enum CodingKeys: String, CodingKey { case kind, targetID = "id", name, detail, avatar, remote }
    public init(from decoder: Decoder) throws {
        let values = try decoder.container(keyedBy: CodingKeys.self)
        kind = try values.decode(Kind.self, forKey: .kind)
        targetID = try values.decode(String.self, forKey: .targetID)
        name = try values.decode(String.self, forKey: .name)
        detail = try values.decodeIfPresent(String.self, forKey: .detail) ?? ""
        avatar = try values.decodeIfPresent(String.self, forKey: .avatar)
        remote = try values.decodeIfPresent(Bool.self, forKey: .remote) ?? false
    }

    /// Where the face comes from, if anywhere.
    public func face(origin: URL) -> FaceSource? {
        guard let avatar, !avatar.isEmpty else { return nil }
        if avatar.hasPrefix("/avatars/"), let url = URL(string: avatar, relativeTo: origin)?.absoluteURL { return .remote(url) }
        if avatar.hasPrefix("data:image/"), let comma = avatar.firstIndex(of: ","), avatar[..<comma].hasSuffix(";base64"),
           let data = Data(base64Encoded: String(avatar[avatar.index(after: comma)...])) { return .inline(data) }
        return nil
    }

    public var initials: String {
        name.split(separator: " ").prefix(2).compactMap(\.first).map(String.init).joined().uppercased()
    }
}

public enum FaceSource: Equatable, Sendable { case remote(URL), inline(Data) }

// MARK: Talking to it

/// The one call the client makes; URLSession in the extension, a fake in tests.
public protocol HTTPTransport: Sendable {
    func data(for request: URLRequest) async throws -> (Data, URLResponse)
}
extension URLSession: HTTPTransport {}

public enum ShareFailure: Error, Equatable, Sendable {
    /// Nothing answered on the bridge's port: Squad isn't open.
    case notRunning
    /// Squad answered but nobody is signed in, or the Squad is read-only.
    case signedOut
    /// Squad refused, in its own words.
    case refused(String)
    /// An answer that wasn't Squad's.
    case unreadable

    public var message: String {
        switch self {
        case .notRunning: "Squad isn't open on this Mac. Open Squad, then try again."
        case .signedOut: "Sign in to Squad on this Mac, then share again."
        case .refused(let reason): reason
        case .unreadable: "Squad didn't answer as expected. Try again."
        }
    }

    /// Whether opening Squad is the way out.
    public var opensSquad: Bool { self == .notRunning || self == .signedOut }
}

public struct ShareReceipt: Decodable, Equatable, Sendable {
    public let messageId: String
}

/// The bridge's share endpoints (server/routes/share.route.mjs). Each call
/// reads the public ownership context first and sends its generation, as the
/// webview and the MCP client do; no account token is held here.
public struct ShareClient: Sendable {
    public let origin: URL
    let transport: any HTTPTransport

    public init(origin: URL, transport: any HTTPTransport = URLSession(configuration: .ephemeral)) {
        self.origin = origin; self.transport = transport
    }

    public func targets() async throws(ShareFailure) -> [ShareTarget] {
        struct List: Decodable { let targets: [ShareTarget] }
        return try await call("/api/share/targets", as: List.self).targets
    }

    public func send(_ text: String, to target: ShareTarget, requestID: UUID) async throws(ShareFailure) -> ShareReceipt {
        let body: [String: String] = ["kind": target.kind.rawValue, "id": target.targetID, "text": text, "requestId": requestID.uuidString.lowercased()]
        return try await call("/api/share", method: "POST", body: try? JSONEncoder().encode(body), as: ShareReceipt.self)
    }

    private struct Envelope<Payload: Decodable>: Decodable { let success: Bool; let data: Payload?; let error: String? }
    private struct Context: Decodable { let generation: String?; let state: String?; let canWrite: Bool? }

    private func call<Payload: Decodable>(_ path: String, method: String = "GET", body: Data? = nil, as: Payload.Type) async throws(ShareFailure) -> Payload {
        let context: Context = try await exchange(request("/api/ownership/context"))
        guard context.state == "ready", let generation = context.generation, !generation.isEmpty else { throw .signedOut }
        var request = request(path, method: method, body: body)
        request.setValue(generation, forHTTPHeaderField: "x-squad-context")
        return try await exchange(request)
    }

    private func request(_ path: String, method: String = "GET", body: Data? = nil) -> URLRequest {
        var request = URLRequest(url: URL(string: path, relativeTo: origin)!.absoluteURL, cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: 20)
        request.httpMethod = method
        request.setValue("application/json", forHTTPHeaderField: "accept")
        if let body { request.httpBody = body; request.setValue("application/json", forHTTPHeaderField: "content-type") }
        return request
    }

    private func exchange<Payload: Decodable>(_ request: URLRequest) async throws(ShareFailure) -> Payload {
        let data: Data
        do { (data, _) = try await transport.data(for: request) } catch { throw .notRunning }
        guard let envelope = try? JSONDecoder().decode(Envelope<Payload>.self, from: data) else {
            // An error answer has no `data` of the payload's shape; read its words.
            if let failure = try? JSONDecoder().decode(Envelope<Empty>.self, from: data), let reason = failure.error, !reason.isEmpty {
                throw Self.failure(reason)
            }
            throw .unreadable
        }
        guard envelope.success, let payload = envelope.data else { throw Self.failure(envelope.error ?? "") }
        return payload
    }

    private struct Empty: Decodable {}

    static func failure(_ reason: String) -> ShareFailure {
        if reason.isEmpty { return .unreadable }
        // The broker's words for "nobody is signed in" (server/ownership/broker.mjs).
        if reason.localizedCaseInsensitiveContains("sign in and select") { return .signedOut }
        return .refused(reason)
    }
}
