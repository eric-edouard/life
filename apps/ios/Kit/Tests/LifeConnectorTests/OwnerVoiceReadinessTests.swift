import Foundation
import LifeTransport
import LifeWire
import ServerAPI
import Synchronization
import Testing

private struct ReadinessMissedWakeAdapter: MissedWakeTurnsSource {
    let api: any HeyLifeReadAPI

    func readMissedWakeTurns() async throws -> [OwnerVoiceTurnInput] {
        try await api.readHeyLifeReadiness().missedWakeTurns.map {
            OwnerVoiceTurnInput(jobId: $0.jobId, turnIndex: $0.turnIndex)
        }
    }
}

private let sampleCandidatesJSON = #"""
    {
      "candidates": [
        {"jobId":"00000000-0000-4000-8000-000000000001","turnIndex":0,"start":1.2,"end":5.0,"day":"2026-12-20","words":[{"text":"Hey","start":1.2,"end":1.6},{"text":"Life,","start":1.6,"end":2.0},{"text":"call","start":2.2,"end":2.7},{"text":"Sam","start":2.7,"end":3.3}]},
        {"jobId":"00000000-0000-4000-8000-000000000002","turnIndex":3,"start":2.0,"end":6.4,"day":"2026-12-19","words":[{"text":"Hey","start":2.0,"end":2.4},{"text":"Life,","start":2.4,"end":2.9},{"text":"what","start":3.0,"end":3.4},{"text":"time","start":3.4,"end":4.0}]},
        {"jobId":"00000000-0000-4000-8000-000000000003","turnIndex":1,"start":0.5,"end":4.1,"day":"2026-12-18","words":[{"text":"Add","start":0.5,"end":0.9},{"text":"milk","start":0.9,"end":1.4}]}
      ]
    }
    """#

@Test func thePhoneAsksWhereARequestEndsWithItsLinesAloneAndReadsNoAnswerAsNone() async throws {
    let host = newHost()
    let answers = Mutex([
        try wireText("life/read_hey_life_request_end.json"),
        #"{"intent":"cancelled","last":null}"#,
        #"{"intent":"no_request","last":null}"#,
        #"{"last":null}"#,
    ])
    let sent = Mutex<[Data]>([])
    let session = Stub.session(host: host) { request in
        sent.withLock { $0.append(request.body) }
        return .json(resultMessage(answers.withLock { $0.removeFirst() }))
    }
    let lifeSession = LifeSession(
        store: MemoryStore(credentials(host: host, access: "access-1")),
        oauth: LifeOAuth(session: session, now: { epoch }), now: { epoch })
    let api = MCPLifeAPI(client: MCPClient(session: lifeSession, urlSession: session))
    let lines = ["Hey Life, call the bank", "are you coming"]
    #expect(try await api.readHeyLifeRequestEnd(lines: lines) == HeyLifeRequestEndReply(intent: .request, last: 2))
    #expect(try await api.readHeyLifeRequestEnd(lines: lines) == HeyLifeRequestEndReply(intent: .cancelled, last: nil))
    #expect(try await api.readHeyLifeRequestEnd(lines: lines) == HeyLifeRequestEndReply(intent: .noRequest, last: nil))
    #expect(try await api.readHeyLifeRequestEnd(lines: lines) == HeyLifeRequestEndReply(intent: nil, last: nil))
    let body = try #require(sent.withLock { $0.first })
    let envelope = try #require(try JSONSerialization.jsonObject(with: body) as? [String: Any])
    let params = try #require(envelope["params"] as? [String: Any])
    #expect(params["name"] as? String == "read_hey_life_request_end")
    let arguments = try #require(params["arguments"] as? [String: Any])
    #expect(Set(arguments.keys) == ["lines"])
    #expect(arguments["lines"] as? [String] == lines)
}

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
            return .json(sampleCandidatesJSON)
        }
        return .json("{}", status: 404)
    }

    let lifeSession = LifeSession(
        store: MemoryStore(credentials(host: host, access: "access-1")),
        oauth: LifeOAuth(session: session, now: { epoch }), now: { epoch })
    let api = MCPLifeAPI(client: MCPClient(session: lifeSession, urlSession: session))
    let serverURL = try #require(URL(string: "https://\(host)/voice"))
    let voiceClient = ServerClient(server: { serverURL }, session: session, token: { "dev-token" })

    let candidates = await loadOwnerVoiceCandidates(missedWakes: ReadinessMissedWakeAdapter(api: api)) { turns in
        try await voiceClient.ownerVoiceCandidates(turns: turns)
    }
    #expect(seenTool.withLock { $0 } == "read_hey_life_readiness")
    #expect(candidates.count == 3)
    #expect(candidates[0].jobId == "00000000-0000-4000-8000-000000000001")
    #expect(candidates[0].day == "2026-12-20")

    let sentBody = try #require(seenCandidateBody.withLock { $0 })
    struct SentBody: Decodable { let turns: [OwnerVoiceTurnInput] }
    let sent = try JSONDecoder().decode(SentBody.self, from: sentBody)
    #expect(
        sent.turns == [
            OwnerVoiceTurnInput(jobId: "00000000-0000-4000-8000-000000000001", turnIndex: 0),
            OwnerVoiceTurnInput(jobId: "00000000-0000-4000-8000-000000000002", turnIndex: 3),
        ])
}

@Test func readinessFailureSkipsCandidatesCallAndSuccessfulEmptyReadStillCallsIt() async throws {
    // 1. Unsupported host (missing `read_hey_life_readiness` tool) and malformed readiness payload:
    //    must return no candidates and never hit `/owner-voice/candidates`.
    for mcpResponse in [
        #"{"jsonrpc":"2.0","id":1,"error":{"code":-32601,"message":"Unknown tool"}}"#,
        resultMessage("{}"),
    ] {
        let host = newHost()
        let candidateCalls = Mutex(0)
        let session = Stub.session(host: host) { request in
            if request.url.path == "/mcp" {
                return .json(mcpResponse)
            }
            if request.url.path == "/voice/owner-voice/candidates" {
                candidateCalls.withLock { $0 += 1 }
                return .json(sampleCandidatesJSON)
            }
            return .json("{}", status: 404)
        }
        let lifeSession = LifeSession(
            store: MemoryStore(credentials(host: host, access: "access-1")),
            oauth: LifeOAuth(session: session, now: { epoch }), now: { epoch })
        let api = MCPLifeAPI(client: MCPClient(session: lifeSession, urlSession: session))
        let serverURL = try #require(URL(string: "https://\(host)/voice"))
        let voiceClient = ServerClient(server: { serverURL }, session: session, token: { "dev-token" })

        let candidates = await loadOwnerVoiceCandidates(missedWakes: ReadinessMissedWakeAdapter(api: api)) { turns in
            try await voiceClient.ownerVoiceCandidates(turns: turns)
        }
        #expect(candidates.isEmpty)
        #expect(candidateCalls.withLock { $0 } == 0)
    }

    // 2. Successful readiness read with empty `missedWakeTurns: []`:
    //    still calls `/owner-voice/candidates` with `turns: []` so server-side "Maybe you" turns are returned.
    let host = newHost()
    let seenBody = Mutex<Data?>(nil)
    let emptyReadinessJSON = #"""
        {
          "observedAt": "2026-12-21T12:00:00.000Z",
          "missedWakeTurns": [],
          "wakes": {"verified": 0, "refusedForVoice": 0, "windowDays": 7},
          "provider": {"lastAnswerAt": null, "lastFailureAt": null},
          "voiceServerReachable": true
        }
        """#
    let session = Stub.session(host: host) { request in
        if request.url.path == "/mcp" {
            return .json(resultMessage(emptyReadinessJSON))
        }
        if request.url.path == "/voice/owner-voice/candidates" {
            seenBody.withLock { $0 = request.body }
            return .json(sampleCandidatesJSON)
        }
        return .json("{}", status: 404)
    }
    let lifeSession = LifeSession(
        store: MemoryStore(credentials(host: host, access: "access-1")),
        oauth: LifeOAuth(session: session, now: { epoch }), now: { epoch })
    let api = MCPLifeAPI(client: MCPClient(session: lifeSession, urlSession: session))
    let serverURL = try #require(URL(string: "https://\(host)/voice"))
    let voiceClient = ServerClient(server: { serverURL }, session: session, token: { "dev-token" })

    let candidates = await loadOwnerVoiceCandidates(missedWakes: ReadinessMissedWakeAdapter(api: api)) { turns in
        try await voiceClient.ownerVoiceCandidates(turns: turns)
    }
    #expect(candidates.count == 3)
    let body = try #require(seenBody.withLock { $0 })
    struct SentBody: Decodable { let turns: [OwnerVoiceTurnInput] }
    #expect(try JSONDecoder().decode(SentBody.self, from: body).turns.isEmpty)
}
