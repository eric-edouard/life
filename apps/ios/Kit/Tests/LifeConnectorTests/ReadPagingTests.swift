import Foundation
import Synchronization
import Testing
@testable import LifeTransport
import LifeWire

struct ReadPagingTests {
    @Test func existingCollectionReadsFollowOpaqueNextAndIfNotOnlyOnPageOne() async throws {
        let host = newHost()
        let seen = Mutex<[Data]>([])
        let session = Stub.session(host: host) { request in
            let params = request.json["params"] as? [String: Any] ?? [:]
            let args = params["arguments"] as? [String: Any] ?? [:]
            seen.withLock { $0.append(try! JSONSerialization.data(withJSONObject: args)) }
            let tool = params["name"] as? String ?? ""
            let field =
                tool == "read_people_and_organizations"
                ? "people" : (tool == "read_instructions" ? "history" : "agents")
            let page =
                args["cursor"] == nil
                ? #"{"version":"v2","\#(field)":[1],"next":"store-position:a/b+opaque"}"#
                : #"{"version":"v2","\#(field)":[2]}"#
            return .json(resultMessage(page))
        }
        let life = LifeSession(
            store: MemoryStore(credentials(host: host)), oauth: LifeOAuth(session: session, now: { epoch }),
            now: { epoch })
        let api = MCPLifeAPI(client: MCPClient(session: life, urlSession: session))
        for (text, field) in [
            (try await api.readPages("read_people_and_organizations", field: "people", ifNot: "v1"), "people"),
            (try await api.readPages("read_registered_agents", field: "agents", ifNot: "v1"), "agents"),
            (try await api.readPages("read_instructions", field: "history", ifNot: "v1", history: true), "history"),
        ] {
            let joined = try #require(JSONSerialization.jsonObject(with: Data(text.utf8)) as? [String: Any])
            #expect(joined[field] as? [Int] == [1, 2])
            #expect(joined["next"] == nil)
        }
        let args = try seen.withLock {
            try $0.map { try #require(JSONSerialization.jsonObject(with: $0) as? [String: Any]) }
        }
        #expect(args.count == 6)
        for index in stride(from: 0, to: args.count, by: 2) {
            #expect(args[index]["limit"] as? Int == 100)
            #expect(args[index]["ifNot"] as? String == "v1")
            #expect(args[index + 1]["ifNot"] == nil)
            #expect(args[index + 1]["cursor"] as? String == "store-position:a/b+opaque")
        }
        #expect(args[4]["history"] as? Bool == true)
    }

    @Test func repeatedCursorIsRefusedRatherThanLooping() async throws {
        let host = newHost()
        let session = Stub.session(host: host) { _ in
            .json(resultMessage(#"{"people":[],"next":"same:opaque"}"#))
        }
        let life = LifeSession(
            store: MemoryStore(credentials(host: host)), oauth: LifeOAuth(session: session, now: { epoch }),
            now: { epoch })
        let api = MCPLifeAPI(client: MCPClient(session: life, urlSession: session))
        await #expect(throws: MCPError.unreadable) { _ = try await api.readPeople(ifNot: nil) }
    }
}
