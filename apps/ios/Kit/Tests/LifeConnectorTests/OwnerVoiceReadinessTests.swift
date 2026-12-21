import Foundation
import LifeTransport
import LifeWire
import ServerAPI
import Synchronization
import Testing

@Test func productionReadinessReadFeedsMissedWakeTurnsIntoOwnerVoiceCandidates() async throws {
    let host = newHost()
    let seenTool = Mutex<String?>(nil)
    let seenCandidateBody = Mutex<Data?>(nil)

    let readinessJSON = #"""
        {
          "observedAt": "2026-12-21T12:00:00.000Z",
          "missedWakeTurns": [
            {"jobId": "00000000-0000-4000-8000-000000000001", "turnIndex": 0, "at": "2026-12-20T09:15:00.000Z"},
            {"jobId": "00000000-0000-4000-8000-000000000002", "turnIndex": 3, "at": "2026-12-19T18:40:00.000Z"}
          ],
          "wakes": {"verified": 5, "refusedForVoice": 2, "windowDays": 7},
          "provider": {"lastAnswerAt": "2026-12-21T11:50:00.000Z", "lastFailureAt": null},
          "voiceServerReachable": true
        }
        """#

    let candidatesJSON = #"""
        {
          "candidates": [
            {"jobId":"00000000-0000-4000-8000-000000000001","turnIndex":0,"start":1.2,"end":5.0,"day":"2026-12-20"},
            {"jobId":"00000000-0000-4000-8000-000000000002","turnIndex":3,"start":2.0,"end":6.4,"day":"2026-12-19"},
            {"jobId":"00000000-0000-4000-8000-000000000003","turnIndex":1,"start":0.5,"end":4.1,"day":"2026-12-18"}
          ]
        }
        """#

    let session = Stub.session(host: host) { request in
        if request.url.path == "/mcp" {
            let envelope =
                (try? JSONSerialization.jsonObject(with: request.body)) as? [String: Any]
            let params = envelope?["params"] as? [String: Any]
            seenTool.withLock { $0 = params?["name"] as? String }
            return .json(resultMessage(readinessJSON))
        }
        if request.url.path == "/voice/owner-voice/candidates" {
            seenCandidateBody.withLock { $0 = request.body }
            return .json(candidatesJSON)
        }
        return .json("{}", status: 404)
    }

    let lifeSession = LifeSession(
        store: MemoryStore(credentials(host: host, access: "access-1")),
        oauth: LifeOAuth(session: session, now: { epoch }), now: { epoch })
    let api = MCPLifeAPI(client: MCPClient(session: lifeSession, urlSession: session))

    let readiness = try await api.readHeyLifeReadiness()
    #expect(seenTool.withLock { $0 } == "read_hey_life_readiness")
    #expect(readiness.voiceServerReachable)
    #expect(readiness.wakes == HeyLifeReadiness.Wakes(verified: 5, refusedForVoice: 2, windowDays: 7))
    #expect(readiness.missedWakeTurns.count == 2)

    let turns = readiness.missedWakeTurns.map { OwnerVoiceTurnInput(jobId: $0.jobId, turnIndex: $0.turnIndex) }
    let serverURL = try #require(URL(string: "https://\(host)/voice"))
    let voiceClient = ServerClient(server: { serverURL }, session: session, token: { "dev-token" })

    let candidates = try await voiceClient.ownerVoiceCandidates(turns: turns)
    #expect(candidates.count == 3)
    #expect(candidates[0].jobId == "00000000-0000-4000-8000-000000000001")
    #expect(candidates[0].day == "2026-12-20")

    let sentBody = try #require(seenCandidateBody.withLock { $0 })
    struct SentBody: Decodable { let turns: [OwnerVoiceTurnInput] }
    let sent = try JSONDecoder().decode(SentBody.self, from: sentBody)
    #expect(sent.turns == turns)
}
