import Foundation
import Synchronization
import Testing

import MacLink
import LifeTransport

@testable import ServerAPI

@Test func anUnpairedClientSendsNothing() async throws {
    let client = ServerClient(server: { nil }, token: { "t" })
    #expect(throws: ServerClient.ClientError.notPaired) { try client.request("/health") }
}

@Test func aServerUnderAPathKeepsItInEveryRequest() throws {
    let client = ServerClient(server: { URL(string: "https://life.example/voice") }, token: { "t" })
    #expect(try client.request("/health").url?.absoluteString == "https://life.example/voice/health")
}

/// Answers the pairing's one read with the status the test set for its host.
private final class Verdict: URLProtocol {
    nonisolated(unsafe) static var status: [String: Int] = [:]  // set by each test before its request is made
    override static func canInit(with request: URLRequest) -> Bool { true }
    override static func canonicalRequest(for request: URLRequest) -> URLRequest { request }
    override func stopLoading() {}
    override func startLoading() {
        guard let url = request.url, let status = Self.status[url.host() ?? ""],
            let response = HTTPURLResponse(url: url, statusCode: status, httpVersion: nil, headerFields: nil)
        else { client?.urlProtocol(self, didFailWithError: URLError(.cannotConnectToHost)) ?? (); return }
        client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
        client?.urlProtocol(self, didLoad: Data(#"{"error":"unauthorized","message":"Bad token."}"#.utf8))
        client?.urlProtocolDidFinishLoading(self)
    }
}

@Test func aCandidateIsKeptOnlyOnceTheServerAcceptsItsToken() async throws {
    let configuration = URLSessionConfiguration.ephemeral
    configuration.protocolClasses = [Verdict.self]
    let session = URLSession(configuration: configuration)
    func candidate(_ host: String) -> Pairing {
        Pairing(server: URL(string: "https://\(host)/voice")!)
    }
    func life(_ host: String) -> LifeSession {
        LifeSession(store: VoiceTestStore(host: host), oauth: LifeOAuth(session: session))
    }
    Verdict.status = ["refuses.example": 401, "accepts.example": 200]
    let kept = Mutex("old-token-0123456789")
    for host in ["refuses.example", "gone.example"] {
        do {
            try await candidate(host).pair(life: life(host), session: session) { pairing in
                kept.withLock { $0 = pairing.server.host() ?? "" }; return true
            }
            Issue.record("\(host) was kept")
        } catch {}
        #expect(kept.withLock { $0 } == "old-token-0123456789", "\(host)")
    }
    try await candidate("accepts.example").pair(life: life("accepts.example"), session: session) { pairing in
        kept.withLock { $0 = pairing.server.host() ?? "" }; return true
    }
    #expect(kept.withLock { $0 } == "accepts.example")
}

private struct VoiceTestStore: TokenStore {
    let host: String
    func load() -> LifeCredentials? {
        let origin = URL(string: "https://\(host)")!
        return LifeCredentials(endpoint: LifeEndpoint(origin: origin, clientID: "test", tokenEndpoint: origin.appending(path: "token"), resource: origin.absoluteString + "/mcp"),
            tokens: LifeTokens(access: "access", refresh: "refresh", expiresAt: .distantFuture))
    }
    func save(_ credentials: LifeCredentials) -> Bool { true }
    func clear() {}
}

private final class VoiceGrant: TokenStore {
    let value = Mutex(VoiceTestStore(host: "phone.example").load())
    func load() -> LifeCredentials? { value.withLock { $0 } }
    func save(_ credentials: LifeCredentials) -> Bool { value.withLock { $0 = credentials }; return true }
    func clear() { value.withLock { $0 = nil } }
}

private final class VoiceAdmission: URLProtocol {
    static let requests = Mutex<[String]>([])
    override static func canInit(with request: URLRequest) -> Bool { true }
    override static func canonicalRequest(for request: URLRequest) -> URLRequest { request }
    override func stopLoading() {}
    override func startLoading() {
        let url = request.url!
        let refresh = url.path == "/token"
        let auth = request.value(forHTTPHeaderField: "Authorization") ?? ""
        Self.requests.withLock { $0.append(refresh ? "refresh" : auth) }
        let status = refresh || auth == "Bearer new" ? 200 : 401
        let reply = HTTPURLResponse(url: url, statusCode: status, httpVersion: nil, headerFields: nil)!
        client?.urlProtocol(self, didReceive: reply, cacheStoragePolicy: .notAllowed)
        if refresh {
            client?.urlProtocol(self, didLoad: Data(#"{"access_token":"new","refresh_token":"rotated","expires_in":3600}"#.utf8))
        }
        client?.urlProtocolDidFinishLoading(self)
    }
}

@Test func voiceBackupReopensTheFileAndSharesRefreshWithTheExtension() async throws {
    let config = URLSessionConfiguration.ephemeral
    config.protocolClasses = [VoiceAdmission.self]
    let session = URLSession(configuration: config)
    let held = VoiceGrant()
    let file = URL.temporaryDirectory.appending(path: UUID().uuidString)
    let lock = file.appendingPathExtension("lock")
    defer { try? FileManager.default.removeItem(at: file); try? FileManager.default.removeItem(at: lock) }
    try Data("pages".utf8).write(to: file)
    let life = LifeSession(store: held, lockURL: lock, oauth: LifeOAuth(session: session))
    let peer = LifeSession(store: held, lockURL: lock, oauth: LifeOAuth(session: session))
    let client = ServerClient.pinned(.init(server: URL(string: "https://phone.example/voice")!), session: session, life: life)
    VoiceAdmission.requests.withLock { $0 = [] }
    try await client.putPack(source: "pendant", name: "1", file: file, sha256: "fixture")
    #expect(VoiceAdmission.requests.withLock { $0 } == ["Bearer access", "refresh", "Bearer new"])
    #expect(try Data(contentsOf: file) == Data("pages".utf8))
    _ = held.save(VoiceTestStore(host: "phone.example").load()!)
    async let a = life.refreshed(rejecting: "access")
    async let b = peer.refreshed(rejecting: "access")
    let answers = try await [a,b]
    #expect(answers == ["new","new"])
    #expect(VoiceAdmission.requests.withLock { $0.filter { $0 == "refresh" }.count } == 2)
}
