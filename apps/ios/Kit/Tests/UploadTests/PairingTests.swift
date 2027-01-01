import Foundation
import Synchronization
import Testing

import MacLink
@testable import LifeTransport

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
    static let statuses = Mutex<[String: [Int]]>([:])
    override static func canInit(with request: URLRequest) -> Bool { true }
    override static func canonicalRequest(for request: URLRequest) -> URLRequest { request }
    override func stopLoading() {}
    override func startLoading() {
        guard let url = request.url,
            let status = Self.statuses.withLock({ replies -> Int? in
                guard let host = url.host(), replies[host]?.isEmpty == false else { return nil }
                return replies[host]?.removeFirst()
            }),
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
    Verdict.statuses.withLock {
        $0 = [
            "refuses.example": [401], "accepts.example": [502, 200], "down.example": [503, 503, 200],
            "cancel.example": [504, 200],
        ]
    }
    let pauses = Mutex(0)
    let kept = Mutex("old-token-0123456789")
    for host in ["refuses.example", "gone.example", "down.example", "cancel.example"] {
        do {
            try await candidate(host).pair(
                life: life(host), session: session,
                sleep: { _ in
                    if host == "cancel.example" { throw CancellationError() }
                    pauses.withLock { $0 += 1 }
                }
            ) { pairing in
                kept.withLock { $0 = pairing.server.host() ?? "" }; return true
            }
            Issue.record("\(host) was kept")
        } catch {}
        #expect(kept.withLock { $0 } == "old-token-0123456789", "\(host)")
    }
    try await candidate("accepts.example").pair(
        life: life("accepts.example"), session: session,
        sleep: { _ in
            pauses.withLock { $0 += 1 }
        }
    ) { pairing in
        kept.withLock { $0 = pairing.server.host() ?? "" }; return true
    }
    #expect(kept.withLock { $0 } == "accepts.example")
    #expect(pauses.withLock { $0 } == 2)
    #expect(Verdict.statuses.withLock { $0["down.example"] } == [200])
    #expect(Verdict.statuses.withLock { $0["cancel.example"] } == [200])
}

private struct VoiceTestStore: TokenStore {
    let host: String
    func load() -> LifeCredentials? {
        let origin = URL(string: "https://\(host)")!
        return LifeCredentials(
            endpoint: LifeEndpoint(
                origin: origin, clientID: "test", tokenEndpoint: origin.appending(path: "token"),
                resource: origin.absoluteString + "/mcp"),
            tokens: LifeTokens(access: "access", refresh: "refresh", expiresAt: .distantFuture))
    }
    func save(_ credentials: LifeCredentials) -> Bool { true }
    func clear() {}
}

private final class VoiceAdmission: URLProtocol {
    static let bodies = Mutex<[Data]>([])
    static let requests = Mutex<[String]>([])
    override static func canInit(with request: URLRequest) -> Bool { true }
    override static func canonicalRequest(for request: URLRequest) -> URLRequest { request }
    override func stopLoading() {}
    override func startLoading() {
        let url = request.url!
        let refresh = url.path == "/token"
        let auth = request.value(forHTTPHeaderField: "Authorization") ?? ""
        Self.requests.withLock { $0.append(refresh ? "refresh" : auth) }
        if !refresh {
            let bytes = requestBody(request)
            Self.bodies.withLock { $0.append(bytes) }
        }
        let status = refresh || (auth == "Bearer new" && !url.path.contains("refused")) ? 200 : 401
        let reply = HTTPURLResponse(url: url, statusCode: status, httpVersion: nil, headerFields: nil)!
        client?.urlProtocol(self, didReceive: reply, cacheStoragePolicy: .notAllowed)
        if refresh {
            client?.urlProtocol(
                self, didLoad: Data(#"{"access_token":"new","refresh_token":"rotated","expires_in":3600}"#.utf8))
        }
        client?.urlProtocolDidFinishLoading(self)
    }
}

@Test func voiceBackupReopensTheFileAndSharesRefreshWithTheExtension() async throws {
    let config = URLSessionConfiguration.ephemeral
    config.protocolClasses = [VoiceAdmission.self]
    let session = URLSession(configuration: config)
    let file = URL.temporaryDirectory.appending(path: UUID().uuidString)
    let lock = file.appendingPathExtension("lock")
    defer { try? FileManager.default.removeItem(at: file); try? FileManager.default.removeItem(at: lock) }
    let saved = file.appendingPathExtension("grant")
    let suite = UUID().uuidString
    let defaults = try #require(UserDefaults(suiteName: suite))
    defer { defaults.removePersistentDomain(forName: suite); try? FileManager.default.removeItem(at: saved) }
    func store() -> LifeToken {
        LifeToken(
            defaults: defaults, readKeychain: { _ in try? String(contentsOf: saved, encoding: .utf8) },
            saveKeychain: { value, _ in
                do { try Data(value.utf8).write(to: saved, options: .atomic); return true } catch { return false }
            }, deleteKeychain: { _ in try? FileManager.default.removeItem(at: saved) }, destination: .phone)
    }
    let held = store()
    let original = try #require(VoiceTestStore(host: "phone.example").load())
    #expect(held.save(original))
    let pages = Data(repeating: 37, count: 131_079)
    try pages.write(to: file)
    let life = LifeSession(store: held, lockURL: lock, oauth: LifeOAuth(session: session))
    let peer = LifeSession(store: store(), lockURL: lock, oauth: LifeOAuth(session: session))
    let client = ServerClient.pinned(
        .init(server: URL(string: "https://phone.example/voice")!), session: session, life: life)
    VoiceAdmission.requests.withLock { $0 = [] }
    try await client.putPack(source: "pendant", name: "1", file: file, sha256: "fixture")
    #expect(VoiceAdmission.requests.withLock { $0 } == ["Bearer access", "refresh", "Bearer new"])
    #expect(VoiceAdmission.bodies.withLock { $0 == [pages, pages] })
    #expect(held.save(original))
    VoiceAdmission.requests.withLock { $0 = [] }
    do {
        try await client.putPack(source: "pendant", name: "refused", file: file, sha256: "fixture")
        Issue.record("Expected a second refusal")
    } catch ServerClient.ClientError.server(status: 401, code: _, message: _) {}
    #expect(VoiceAdmission.requests.withLock { $0 } == ["Bearer access", "refresh", "Bearer new"])
    #expect(VoiceAdmission.bodies.withLock { $0 == [pages, pages, pages, pages] })
    #expect(try Data(contentsOf: file) == pages)
    #expect(held.save(original))
    async let a = life.refreshed(rejecting: "access")
    async let b = peer.refreshed(rejecting: "access")
    let answers = try await [a, b]
    #expect(answers == ["new", "new"])
    #expect(VoiceAdmission.requests.withLock { $0.filter { $0 == "refresh" }.count } == 2)
}
