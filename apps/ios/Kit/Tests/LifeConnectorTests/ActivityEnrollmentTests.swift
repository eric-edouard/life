import CryptoKit
import Foundation
import Glance
@testable import LifeTransport
import LifeWire
import MacLink
import Synchronization
import Testing

private func testEnrollment() -> ActivityEnrollment {
    let store = Mutex<[String: String]>([:])
    return ActivityEnrollment(
        read: { account in store.withLock { $0[account] } },
        add: { value, account in
            store.withLock {
                guard $0[account] == nil else { return false }
                $0[account] = value
                return true
            }
        },
        write: { value, account in
            store.withLock { $0[account] = value }; return true
        },
        delete: { account in store.withLock { $0[account] = nil } })
}

struct ActivityEnrollmentTests {
    @Test func webCryptoFixtureBindsReplyToExactRequestAndGrant() throws {
        struct Vector: Decodable {
            let origin, clientId, activityProof, method: String
            let counter: Int64
            let box, replyBox: Data
            let status: Int
        }
        let url = URL(filePath: #filePath).deletingLastPathComponent().deletingLastPathComponent()
            .deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
            .appending(path: "server/src/host/http/activity-direct.fixture.json")
        let fixture = try JSONDecoder().decode(Vector.self, from: Data(contentsOf: url))
        let base = "life://pair?life=\(fixture.origin)/&code=A1B2C3&phoneProof=" + String(repeating: "A", count: 43)
        let qr = base + "&activityProof=" + fixture.activityProof
        let scanned = try #require(PairLink(link: testURL(qr), destination: .phone)?.life)
        let proof = try #require(scanned.activityProof)
        #expect(scanned.transportProof != fixture.activityProof)
        #expect(PairLink(link: testURL(qr + "&activityProof=x"), destination: .phone) == nil)
        #expect(PairLink(link: testURL(base + "&activityProof=x"), destination: .phone) == nil)
        let endpoint = LifeEndpoint(
            origin: scanned.origin, clientID: fixture.clientId, tokenEndpoint: scanned.origin, resource: fixture.origin)
        let store = testEnrollment()
        try store.confirm(proof, for: endpoint)
        let exchange = try store.request(for: endpoint, method: fixture.method)
        #expect(exchange.counter == fixture.counter)
        let clear = try AES.GCM.open(
            AES.GCM.SealedBox(combined: fixture.box), using: SymmetricKey(data: proof),
            authenticating: exchange.aad())
        #expect(try (JSONSerialization.jsonObject(with: clear) as? [String: Any])?["generation"] as? Int == 7)
        let reply = try JSONEncoder().encode(["box": fixture.replyBox])
        _ = try exchange.open(reply, status: fixture.status, request: fixture.box)
        #expect(throws: (any Error).self) { try exchange.open(reply, status: 409, request: fixture.box) }
        #expect(throws: (any Error).self) { try exchange.open(reply, status: 200, request: Data()) }
        #expect(throws: (any Error).self) { try exchange.open(Data("{}".utf8), status: 200, request: fixture.box) }
    }

    @Test func cancelledOrInterruptedConfirmationKeepsSameGrantAndCounter() async throws {
        let store = testEnrollment()
        let credentials = credentials(host: newHost())
        let grant = MemoryStore(credentials)
        let session = LifeSession(store: grant, now: { epoch })
        let endpoint = try await session.pairing()
        let proof = Data(repeating: 8, count: 32)
        let cancelled = Task {
            withUnsafeCurrentTask { $0?.cancel() }
            try store.confirm(proof, for: endpoint)
        }
        await #expect(throws: CancellationError.self) { try await cancelled.value }
        #expect(throws: MCPError.notPaired) { try store.request(for: endpoint, method: "PUT") }
        try store.confirm(proof, for: endpoint)
        _ = try store.request(for: endpoint, method: "PUT")  // No reply before termination.
        try store.confirm(proof, for: endpoint)
        #expect(throws: MCPError.notPaired) { try store.confirm(Data(repeating: 1, count: 32), for: endpoint) }
        #expect(try store.request(for: endpoint, method: "DELETE").counter == 2)
        let restarted = LifeSession(store: grant, now: { epoch })
        #expect(try await restarted.bearer(of: endpoint) == credentials.tokens.access)
        #expect(throws: MCPError.notPaired) {
            try store.request(
                for: LifeEndpoint(
                    origin: endpoint.origin, clientID: "different", tokenEndpoint: endpoint.tokenEndpoint,
                    resource: endpoint.resource), method: "PUT")
        }
        store.forget(endpoint)
        #expect(throws: MCPError.notPaired) { try store.request(for: endpoint, method: "PUT") }
    }

    @Test func interceptedDirectRegistrationRenewsClearsAndRejectsAnOldAcknowledgment() async throws {
        let host = newHost()
        let held = credentials(host: host)
        let endpoint = held.endpoint
        let proof = Data(repeating: 63, count: 32)
        let store = testEnrollment()
        try store.confirm(proof, for: endpoint)
        let sent = Mutex<[Data]>([])
        let previous = Mutex<Data?>(nil)
        let first = Mutex<Data?>(nil)
        let session = Stub.session(host: host) { request in
            do {
                if request.url.path.hasSuffix("/token") { return tokenReply(access: "access-2") }
                let wire = try JSONDecoder().decode(ActivityExchange.Request.self, from: request.body)
                #expect(request.json.keys.sorted() == ["box", "counter"])
                let exchange = ActivityExchange(
                    endpoint: endpoint, method: request.method, counter: wire.counter, proof: proof)
                let key = SymmetricKey(data: proof)
                let body = try AES.GCM.open(
                    AES.GCM.SealedBox(combined: wire.box), using: key, authenticating: exchange.aad())
                if first.withLock({ $0 == nil }) {
                    #expect(wire.counter == 1)
                    first.withLock { $0 = wire.box }
                    return Reply(status: 401)
                }
                #expect(first.withLock { $0 } != wire.box)
                let count = sent.withLock {
                    $0.append(body); return $0.count
                }
                #expect(wire.counter == Int64(count + 1))
                if count == 4, let earlier = previous.withLock({ $0 }) { return Reply(chunks: [earlier]) }
                let status = count == 1 ? 409 : 200
                let ack =
                    count == 1
                    ? #"{"generation":4102444800000}"#
                    : (request.method == "PUT" ? #"{"stored":true}"# : #"{"cleared":true}"#)
                let sealed = try AES.GCM.seal(
                    Data(ack.utf8), using: key, authenticating: exchange.aad(request: wire.box, status: status))
                let reply = try JSONEncoder().encode(["box": sealed.combined])
                if count == 2 { previous.withLock { $0 = reply } }
                return Reply(status: status, chunks: [reply])
            } catch {
                Issue.record(error)
                return Reply(status: 403)
            }
        }
        let life = LifeSession(store: MemoryStore(held), oauth: LifeOAuth(session: session), now: { epoch })
        var client = MCPClient(
            session: life, urlSession: session, activityRegistration: isolatedActivityKeys().registration)
        client.enrollment = store
        let mcp = client
        let token = String(repeating: "ab", count: 32)
        await #expect(throws: ActivityKeyRenewed.self) { try await mcp.setLiveActivityToken(token, askId: nil) }
        try await mcp.setLiveActivityToken(token, askId: UUID())
        try await mcp.clearLiveActivityTokens()
        await #expect(throws: (any Error).self) { try await mcp.setLiveActivityToken(token, askId: nil) }
        let bodies = try sent.withLock { try $0.map { try JSONSerialization.jsonObject(with: $0) as? [String: Any] } }
        try #require(bodies.count == 4)
        #expect(bodies[1]?["token"] as? String == token)
        #expect(bodies[1]?["activityKey"] as? String != bodies[0]?["activityKey"] as? String)
        #expect(bodies[2]?["activityKey"] == nil)
        #expect(bodies[3]?["activityKey"] as? String != bodies[1]?["activityKey"] as? String)
    }
}

extension ActivityEnrollmentTests {
    @Test func existingDirectPhoneConfirmsOnceAndRestartsWithoutRePairing() async throws {
        let host = newHost()
        let held = credentials(host: host)
        let endpoint = held.endpoint
        let proof = Data(repeating: 42, count: 32)
        let qr =
            "life://activity-confirm?origin=\(endpoint.origin)&clientId=\(endpoint.clientID)&activityProof="
            + String(proof.base64EncodedString().dropLast())
        let grant = MemoryStore(held)
        let store = testEnrollment()
        let seen = Mutex<[String]>([])
        let session = Stub.session(host: host) { request in
            let count = seen.withLock {
                $0.append(request.method); return $0.count
            }
            if request.method == "GET" { return .json(#"{"confirmationRequired":true}"#) }
            do {
                let wire = try JSONDecoder().decode(ActivityExchange.Request.self, from: request.body)
                let exchange = ActivityExchange(
                    endpoint: endpoint, method: request.method, counter: wire.counter, proof: proof)
                let key = SymmetricKey(data: proof)
                let body = try AES.GCM.open(
                    AES.GCM.SealedBox(combined: wire.box), using: key, authenticating: exchange.aad())
                if request.method == "POST" {
                    #expect(String(bytes: body, encoding: .utf8) == #"{"confirm":true}"#)
                    #expect(store.read(endpoint.activityOwner) == nil)
                } else {
                    #expect(request.method == "PUT")
                    #expect(store.read(endpoint.activityOwner) != nil)
                }
                #expect(wire.counter == Int64(count - 1))
                if count == 2 { return Reply(failure: .networkConnectionLost) }
                if count == 3 { return .json(#"{"expired":true}"#, status: 410) }
                let ack = request.method == "POST" ? #"{"confirmed":true}"# : #"{"stored":true}"#
                let sealed = try AES.GCM.seal(
                    Data(ack.utf8), using: key, authenticating: exchange.aad(request: wire.box, status: 200))
                return Reply(chunks: [try JSONEncoder().encode(["box": sealed.combined])])
            } catch {
                Issue.record(error)
                return Reply(status: 403)
            }
        }
        func restart() -> MCPClient {
            let life = LifeSession(store: grant, oauth: LifeOAuth(session: session), now: { epoch })
            var client = MCPClient(
                session: life, urlSession: session, activityRegistration: isolatedActivityKeys().registration)
            client.enrollment = store
            return client
        }
        let mcp = restart()
        let offer = try #require(try await mcp.readActivityOffer())
        #expect(PairLink(link: testURL(qr), destination: .phone) == nil)
        #expect(throws: ActivityScanError.wrongPhone) {
            try offer.scan(qr.replacingOccurrences(of: "client-1", with: "client-2"))
        }
        #expect(throws: ActivityScanError.wrongPhone) {
            try offer.scan(qr.replacingOccurrences(of: host, with: "other.example"))
        }
        #expect(throws: ActivityScanError.invalid) { try offer.scan(qr + "&clientId=client-1") }
        #expect(throws: ActivityScanError.invalid) {
            try offer.scan("life://pair?life=https://life.example&code=ABC123")
        }
        let code = try offer.scan(qr)
        try await mcp.confirmActivity(nil)  // Scan alone, then Cancel.
        #expect(store.read(endpoint.pendingActivityOwner) == nil)
        #expect(seen.withLock { $0 } == ["GET"])
        await #expect(throws: MCPError.unreachable) { try await mcp.confirmActivity(code) }
        #expect(store.read(endpoint.pendingActivityOwner) != nil)
        await #expect(throws: MCPError.notPaired) { try await mcp.setLiveActivityToken("abc", askId: nil) }
        await #expect(throws: (any Error).self) { try await restart().confirmActivity(nil) }
        #expect(store.read(endpoint.pendingActivityOwner) != nil)
        let resumed = restart()
        try await resumed.confirmActivity(nil)
        #expect(store.read(endpoint.pendingActivityOwner) == nil)
        try await resumed.setLiveActivityToken(String(repeating: "ab", count: 32), askId: nil)
        try await resumed.confirmActivity(code)
        #expect(try await restart().readActivityOffer() == nil)
        #expect(grant.load() == held)
        #expect(seen.withLock { $0 } == ["GET", "POST", "POST", "POST", "PUT"])
    }

    @Test func expiredScanDoesNotConfirmOrChangeTheGrant() async throws {
        let host = newHost()
        let held = credentials(host: host)
        let endpoint = held.endpoint
        let grant = MemoryStore(held)
        let store = testEnrollment()
        let proof = Data(repeating: 42, count: 32)
        let session = Stub.session(host: host) { request in
            if request.method == "GET" { return .json(#"{"confirmationRequired":false}"#) }
            do {
                let wire = try JSONDecoder().decode(ActivityExchange.Request.self, from: request.body)
                let exchange = ActivityExchange(endpoint: endpoint, method: "POST", counter: wire.counter, proof: proof)
                let sealed = try AES.GCM.seal(
                    Data(#"{"expired":true}"#.utf8), using: SymmetricKey(data: proof),
                    authenticating: exchange.aad(request: wire.box, status: 410))
                return Reply(status: 410, chunks: [try JSONEncoder().encode(["box": sealed.combined])])
            } catch {
                Issue.record(error)
                return Reply(status: 403)
            }
        }
        let life = LifeSession(store: grant, now: { epoch })
        var client = MCPClient(session: life, urlSession: session)
        client.enrollment = store
        let mcp = client
        #expect(try await mcp.readActivityOffer() == nil)
        let qr =
            "life://activity-confirm?origin=\(endpoint.origin)&clientId=\(endpoint.clientID)&activityProof="
            + String(proof.base64EncodedString().dropLast())
        let code = try ActivityOffer(endpoint: endpoint).scan(qr)
        await #expect(throws: MCPError.gone) { try await mcp.confirmActivity(code) }
        #expect(store.read(endpoint.pendingActivityOwner) == nil)
        #expect(store.read(endpoint.activityOwner) == nil)
        #expect(grant.load() == held)
    }
}
