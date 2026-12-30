@testable import LifeTransport
@testable import LifeWire
import Foundation
@testable import MacLink
import Synchronization
import Testing

/// RFC 7636, appendix B.
@Test func theChallengeIsTheRFCsForItsVerifier() {
    #expect(
        LifeOAuth.challenge(for: "dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk")
            == "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM")
    #expect(LifeOAuth.newVerifier().count == 43)
}

/// A Life's sign-in: its metadata, a registration, an approval by code, tokens.
private func life(host: String, code: String = "ABC234") -> @Sendable (Seen) -> Reply {
    { request in
        let origin = "https://\(host)"
        switch request.url.path {
        case "/.well-known/oauth-protected-resource/mcp", "/.well-known/oauth-protected-resource":
            return .json(#"{"resource":"\#(origin)/mcp","authorization_servers":["\#(origin)/auth"]}"#)
        case "/.well-known/oauth-authorization-server/auth":
            return .json(
                #"{"issuer":"\#(origin)/auth","authorization_endpoint":"\#(origin)/auth/oauth2/authorize","token_endpoint":"\#(origin)/auth/oauth2/token","registration_endpoint":"\#(origin)/auth/oauth2/register"}"#
            )
        case "/auth/oauth2/register":
            return .json(#"{"client_id":"client-9"}"#, status: 201)
        case "/auth/oauth2/authorize":
            guard request.form["pairing"] == code else { return .json("<form>", status: 200) }
            return Reply(
                status: 302,
                redirect: "http://127.0.0.1/life-app?code=auth-code&state=\(request.form["state"] ?? "")")
        case "/auth/oauth2/token":
            return request.form["grant_type"] == "refresh_token" && request.form["refresh_token"] != "refresh-2"
                ? .json(#"{"error":"invalid_grant"}"#, status: 400) : tokenReply(access: "access-9")
        default: return Reply(status: 404)
        }
    }
}

@Test func theFullPairingTradesTheCodeForTokens() async throws {
    let host = newHost()
    let posts = Mutex<[String: Seen]>([:])
    let handler = life(host: host)
    let session = Stub.session(host: host) { request in
        posts.withLock { $0[request.url.path] = request }
        return handler(request)
    }
    let steps = Mutex<[LifeOAuth.Step]>([])
    let proof = String(Data(repeating: 42, count: 32).base64EncodedString().dropLast())
    let qr =
        "life://pair?life=https://\(host)&code=ABC234&phoneProof=" + String(repeating: "p", count: 43)
        + "&activityProof=" + proof
    let link = try #require(PairLink(link: testURL(qr), destination: .phone)?.life)
    let found = try await LifeOAuth(session: session, now: { epoch }).pair(link) { step in
        steps.withLock { $0.append(step) }
    }
    for request in posts.withLock({ Array($0.values) }) {
        #expect(!request.url.absoluteString.contains(proof))
        #expect(String(bytes: request.body, encoding: .utf8)?.contains(proof) == false)
        #expect(request.form["activityProof"] == nil)
    }
    #expect(steps.withLock { $0 } == [.registering, .approving, .exchanging])
    #expect(found.endpoint.clientID == "client-9")
    #expect(found.endpoint.resource == "https://\(host)/mcp")
    #expect(
        found.tokens == LifeTokens(access: "access-9", refresh: "refresh-2", expiresAt: epoch.addingTimeInterval(3600)))
    let registration = try #require(posts.withLock { $0["/auth/oauth2/register"] })
    #expect(registration.json["client_name"] as? String == "Life for iPhone")
    // The challenge sent for approval is the verifier's, sent when the code is traded.
    let approval = try #require(posts.withLock { $0["/auth/oauth2/authorize"] })
    let exchange = try #require(posts.withLock { $0["/auth/oauth2/token"] })
    #expect(approval.form["phoneProof"] == String(repeating: "p", count: 43))
    #expect(exchange.form["phoneProof"] == nil)
    #expect(approval.form["code_challenge_method"] == "S256")
    #expect(approval.form["code_challenge"] == LifeOAuth.challenge(for: try #require(exchange.form["code_verifier"])))
    #expect(exchange.form["code"] == "auth-code")
}

@Test func aWrongOrExpiredCodeIsTheFormAgain() async throws {
    let host = newHost()
    let session = Stub.session(host: host, life(host: host))
    await #expect(throws: MCPError.wrongCode) {
        try await LifeOAuth(session: session).pair(LifePairing(origin: URL(string: "https://\(host)")!, code: "ZZZ999"))
    }
}

@Test func metadataIsAlsoFoundWithoutTheMCPPath() async throws {
    let host = newHost()
    let inner = life(host: host)
    let session = Stub.session(host: host) { request in
        request.url.path.hasSuffix("-resource/mcp") ? Reply(status: 404) : inner(request)
    }
    let paired = try await LifeOAuth(session: session).pair(
        LifePairing(origin: URL(string: "https://\(host)")!, code: "ABC234"))
    #expect(paired.endpoint.clientID == "client-9")
}

@Test func aRefreshLifeRefusesIsUnknownPhone() async throws {
    let host = newHost()
    let session = Stub.session(host: host, life(host: host))
    let oauth = LifeOAuth(session: session, now: { epoch })
    // "refresh-1" is not the one Life holds.
    await #expect(throws: MCPError.unknownPhone) { try await oauth.refresh(credentials(host: host)) }
}

@Test func aLinkRefusedDuringRefreshIsAskedOnceNotTwice() async throws {
    let host = newHost()
    let calls = Mutex(0)
    let session = Stub.session(host: host) { _ in
        calls.withLock { $0 += 1 }
        return Reply(failure: .userAuthenticationRequired)
    }
    let oauth = LifeOAuth(session: session, now: { epoch })
    await #expect(throws: MCPError.unknownPhone) { try await oauth.refresh(credentials(host: host)) }
    #expect(calls.withLock { $0 } == 1)
}

@Test func aRefreshWhoseReplyWasLostIsAskedOnceMore() async throws {
    let host = newHost()
    let calls = Mutex(0)
    let inner = life(host: host)
    let session = Stub.session(host: host) { request in
        guard request.form["grant_type"] == "refresh_token" else { return inner(request) }
        return calls.withLock { n in
            n += 1
            switch n {
            case 1: return Reply(failure: .networkConnectionLost)
            // The tunnel lost Life's answer: a 502, then a 400 that is not Life's word on the grant.
            case 3: return .json("bad gateway", status: 502)
            case 5: return .json(#"{"error":"unsupported_grant_type"}"#, status: 400)
            default: return tokenReply(access: "access-9")
            }
        }
    }
    let stored = credentials(host: host)
    let oauth = LifeOAuth(session: session, now: { epoch })
    let held = LifeCredentials(
        endpoint: stored.endpoint, tokens: LifeTokens(access: "a", refresh: "refresh-2", expiresAt: epoch))
    for _ in 0..<3 { #expect(try await oauth.refresh(held).access == "access-9") }
    #expect(calls.withLock { $0 } == 6)
}

@Test func theApprovalsRedirectIsDeclinedNotFollowed() async throws {
    let session = URLSession(configuration: .ephemeral)
    let task = session.dataTask(with: URL(string: "https://life.test/authorize")!)
    let response = HTTPURLResponse(
        url: task.originalRequest!.url!, statusCode: 302, httpVersion: nil,
        headerFields: ["location": "http://127.0.0.1/x"])!
    let followed = await NoRedirect().urlSession(
        session, task: task, willPerformHTTPRedirection: response,
        newRequest: URLRequest(url: URL(string: "http://127.0.0.1/x")!))
    #expect(followed == nil)
}

@MainActor @Test func macApprovalAndRevocationNeverRequestAnotherLink() async throws {
    let host = newHost()
    let proof = String(repeating: "m", count: 43)
    let raw =
        "life://pair?life=https://\(host)&code=ABC234&mac=\(proof)&relay=https://relay.example&macAppProof=\(proof)"
    let url = try #require(URL(string: raw))
    let pairing = try #require(PairLink(link: url, destination: .mac)?.life)
    let calls = Mutex<[Seen]>([])
    let handler = life(host: host)
    let session = Stub.session(host: host) { request in
        calls.withLock { $0.append(request) }
        if request.url.path == "/mcp" { return Reply(status: 401) }
        if request.form["grant_type"] == "refresh_token" {
            return .json(#"{"error":"invalid_grant"}"#, status: 400)
        }
        return handler(request)
    }
    let oauth = LifeOAuth(session: session, now: { epoch })
    let suite = UUID().uuidString
    let defaults = try #require(UserDefaults(suiteName: suite))
    defer { defaults.removePersistentDomain(forName: suite) }
    let saved = Mutex<[String: String]>([:])
    let read: @Sendable (String) -> String? = { account in saved.withLock { $0[account] } }
    let save: @Sendable (String, String) -> Bool = { value, account in
        saved.withLock { $0[account] = value }
        return true
    }
    func dialIDs() throws -> [String] {
        let secret = try #require(
            MacLinkSecret.read(readRaw: read, add: save, save: save, acquireRecoveryLock: { nil }))
        return MacLinkDialer.ids(of: secret)
    }
    let original = try dialIDs()
    #expect(!original.isEmpty)
    #expect(try dialIDs() == original)
    let store = LifeToken(
        defaults: defaults, readKeychain: read, saveKeychain: save,
        deleteKeychain: { account in saved.withLock { $0[account] = nil } }, destination: .mac)
    var requests = 0
    func launch(_ tokens: LifeToken, link: URL?) async {
        await tokens.pairLocalMacIfFresh(readLink: {
            requests += 1
            return link
        }) { local in
            guard let localPairing = PairLink(link: local, destination: .mac)?.life,
                localPairing == pairing, let credentials = try? await oauth.pair(localPairing)
            else { Issue.record("Local pairing failed"); return }
            #expect(tokens.save(credentials))
        }
    }
    store.clear()  // A read before first pairing is not a revocation.
    #expect(!store.wasRevoked)
    await launch(store, link: nil)
    #expect(store.load() == nil)
    await launch(store, link: url)
    let paired = try #require(store.load())
    await launch(store, link: url)
    #expect(requests == 2)
    let posts = calls.withLock { $0 }
    #expect(posts.first { $0.url.path.hasSuffix("/register") }?.json["client_name"] as? String == "Life Desktop")
    let approval = try #require(posts.first { $0.url.path.hasSuffix("/authorize") })
    #expect(approval.form["macAppProof"] == proof)
    #expect(approval.form["phoneProof"] == nil)
    let client = MCPClient(session: LifeSession(store: store, oauth: oauth, now: { epoch }), urlSession: session)
    for _ in 0..<2 {
        await #expect(throws: MCPError.unknownPhone) { try await client.call("read_thread") }
    }
    // A refusal keeps the pairing; relaunching never pairs itself again.
    #expect(store.reload() == paired)
    let afterRefusal = LifeToken(
        defaults: defaults, readKeychain: read, saveKeychain: save,
        deleteKeychain: { account in saved.withLock { $0[account] = nil } }, destination: .mac)
    await launch(afterRefusal, link: url)
    #expect(requests == 2)
    #expect(afterRefusal.load() == paired)

    // Explicit Forget clears the pairing, marks it revoked, and relaunching still never pairs itself again.
    store.clear()
    #expect(store.reload() == nil)
    #expect(saved.withLock { $0.isEmpty })
    let restarted = LifeToken(
        defaults: defaults, readKeychain: read, saveKeychain: save,
        deleteKeychain: { account in saved.withLock { $0[account] = nil } }, destination: .mac)
    await launch(restarted, link: url)
    #expect(requests == 2)
    #expect(restarted.load() == nil)
    #expect(restarted.wasRevoked)
    #expect(restarted.save(paired))
    #expect(!restarted.wasRevoked)
    let replacement = try dialIDs()
    #expect(!replacement.isEmpty)
    #expect(Set(original).isDisjoint(with: replacement))
    #expect(
        calls.withLock { $0.dropFirst(posts.count).map { $0.url.path } } == [
            "/mcp", "/auth/oauth2/token", "/mcp", "/auth/oauth2/token",
        ])
}
