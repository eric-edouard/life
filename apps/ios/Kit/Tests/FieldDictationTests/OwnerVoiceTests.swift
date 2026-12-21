import Foundation
@testable import ServerAPI
import Testing

@Test func ownerVoiceUsesOnlyThePairedEndpointAndBoundsTheSample() throws {
    let client = ServerClient(server: { URL(string: "https://voice.test") }, token: { "test" })
    let read = try client.ownerVoiceRequest(sample: nil)
    let save = try client.ownerVoiceRequest(sample: Data(repeating: 1, count: 1_048_576))
    #expect(read.httpMethod == "GET")
    #expect(save.httpMethod == "POST")
    #expect(save.value(forHTTPHeaderField: "Content-Type") == "audio/ogg")
    for request in [read, save] {
        #expect(request.url?.absoluteString == "https://voice.test/owner-voice")
        #expect(request.value(forHTTPHeaderField: "Authorization") == "Bearer test")
    }
    for sample in [Data(), Data(repeating: 1, count: 1_048_577)] {
        #expect(throws: URLError.self) { try client.ownerVoiceRequest(sample: sample) }
    }
    #expect(throws: ServerClient.ClientError.notPaired) { try ServerClient.unpaired.ownerVoiceRequest(sample: nil) }
}

@Test func ownerVoiceRefusesAnOldPairingAndCancelledSave() async throws {
    let fence = PairingFence()
    let server = try #require(URL(string: "https://voice.test"))
    let client = try #require(fence.client(.init(server: server, token: "test")))
    fence.advance()
    await #expect(throws: CancellationError.self) { try await client.saveOwnerVoice(Data([1])) }
    let cancelled = Task {
        withUnsafeCurrentTask { $0?.cancel() }
        return try await ServerClient.unpaired.saveOwnerVoice(Data([1]))
    }
    await #expect(throws: CancellationError.self) { try await cancelled.value }
}

@Test func ownerVoiceDecodesOldAndNewHostShapesAndDeterminesThinness() throws {
    // Older host omits `exemplars`: decodes cleanly and stays non-thin (hides new flow).
    for state in OwnerVoiceState.allCases {
        let data = Data(#"{"state":"\#(state.rawValue)"}"#.utf8)
        let status = try JSONDecoder().decode(OwnerVoiceStatus.self, from: data)
        #expect(status.state == state)
        #expect(status.exemplars == nil)
        #expect(!status.isThin)
    }
    let future = Data(#"{"state":"pending"}"#.utf8)
    let futureStatus = try JSONDecoder().decode(OwnerVoiceStatus.self, from: future)
    #expect(futureStatus.state == .unknown)
    #expect(!futureStatus.isThin)
    #expect(throws: DecodingError.self) {
        try JSONDecoder().decode(OwnerVoiceStatus.self, from: Data("{}".utf8))
    }

    // New host includes `exemplars`: thin only when ready and exemplars < 3.
    let thin0 = try JSONDecoder().decode(OwnerVoiceStatus.self, from: Data(#"{"state":"ready","exemplars":0}"#.utf8))
    let thin1 = try JSONDecoder().decode(OwnerVoiceStatus.self, from: Data(#"{"state":"ready","exemplars":1}"#.utf8))
    let thin2 = try JSONDecoder().decode(OwnerVoiceStatus.self, from: Data(#"{"state":"ready","exemplars":2}"#.utf8))
    let ready3 = try JSONDecoder().decode(OwnerVoiceStatus.self, from: Data(#"{"state":"ready","exemplars":3}"#.utf8))
    let ready6 = try JSONDecoder().decode(OwnerVoiceStatus.self, from: Data(#"{"state":"ready","exemplars":6}"#.utf8))
    let windowsUnavailable = try JSONDecoder().decode(
        OwnerVoiceStatus.self, from: Data(#"{"state":"unavailable","exemplars":0}"#.utf8))
    let needed0 = try JSONDecoder().decode(
        OwnerVoiceStatus.self, from: Data(#"{"state":"needed","exemplars":0}"#.utf8))

    #expect(thin0.isThin)
    #expect(thin1.isThin)
    #expect(thin2.isThin)
    #expect(!ready3.isThin)
    #expect(!ready6.isThin)
    #expect(!windowsUnavailable.isThin)
    #expect(!needed0.isThin)
}

@Test func ownerVoiceCandidatesAndConfirmRequestsUsePairedEndpoints() throws {
    let client = ServerClient(server: { URL(string: "https://voice.test") }, token: { "test" })
    let candidates = try client.ownerVoiceCandidatesRequest()
    let confirm = try client.ownerVoiceConfirmRequest()
    #expect(candidates.httpMethod == "POST")
    #expect(candidates.url?.absoluteString == "https://voice.test/owner-voice/candidates")
    #expect(candidates.value(forHTTPHeaderField: "Authorization") == "Bearer test")
    #expect(candidates.value(forHTTPHeaderField: "Content-Type") == "application/json")
    #expect(confirm.httpMethod == "POST")
    #expect(confirm.url?.absoluteString == "https://voice.test/owner-voice/confirm")
    #expect(confirm.value(forHTTPHeaderField: "Authorization") == "Bearer test")
    #expect(confirm.value(forHTTPHeaderField: "Content-Type") == "application/json")
    #expect(throws: ServerClient.ClientError.notPaired) { try ServerClient.unpaired.ownerVoiceCandidatesRequest() }
    #expect(throws: ServerClient.ClientError.notPaired) { try ServerClient.unpaired.ownerVoiceConfirmRequest() }
}

@Test func candidatesAndReadinessTurnsDecodingFilterWordlessClipsAndMatchContracts() async throws {
    // Lane 1 clean-clips contract: `{ "candidates": [{ jobId, turnIndex, start, end, day, words: [{ text, start, end }] }] }`, capped at 8.
    let sampleWords =
        #"[{"text":"Hey","start":1.0,"end":1.4},{"text":"Life,","start":1.4,"end":1.8},{"text":"remind","start":2.0,"end":2.5},{"text":"me","start":2.5,"end":2.9}]"#
    let items = (0..<10).map { i in
        #"{"jobId":"00000000-0000-4000-8000-00000000000\#(i)","turnIndex":\#(i),"start":1.0,"end":5.5,"day":"2026-12-20","words":\#(sampleWords)}"#
    }.joined(separator: ",")
    let wrapped = try OwnerVoiceCandidatesReply.decode(Data(#"{"candidates":[\#(items)]}"#.utf8))
    #expect(wrapped.count == 8)
    #expect(wrapped[0].jobId == "00000000-0000-4000-8000-000000000000")
    #expect(wrapped[0].turnIndex == 0)
    #expect(wrapped[0].start == 1.0)
    #expect(wrapped[0].end == 5.5)
    #expect(wrapped[0].day == "2026-12-20")
    #expect(wrapped[0].words.count == 4)

    // Words convert into valid TimedWords tuples (`[startMs, endMs, utf16Length]`) covering the whole joined text.
    let readAlong = try #require(wrapped[0].readAlong)
    #expect(readAlong.text == "Hey Life, remind me")
    #expect(readAlong.timedWords == [[0, 400, 3], [400, 800, 6], [1_000, 1_500, 7], [1_500, 1_900, 3]])
    #expect(readAlong.timedWords.reduce(0) { $0 + Int($1[2]) } == readAlong.text.utf16.count)

    // Without words (missing `words`, empty `words`, or whitespace-only words), clips are dropped: never fall back to a bare play button.
    let wordlessJSON = #"""
        {
          "candidates": [
            {"jobId":"00000000-0000-4000-8000-000000000001","turnIndex":0,"start":1.0,"end":5.0,"day":"2026-12-20"},
            {"jobId":"00000000-0000-4000-8000-000000000002","turnIndex":1,"start":1.0,"end":5.0,"day":"2026-12-20","words":[]},
            {"jobId":"00000000-0000-4000-8000-000000000003","turnIndex":2,"start":1.0,"end":5.0,"day":"2026-12-20","words":[{"text":"  ","start":1.0,"end":2.0}]}
          ]
        }
        """#
    #expect(try OwnerVoiceCandidatesReply.decode(Data(wordlessJSON.utf8)).isEmpty)

    // Older host omitting `candidates` decodes cleanly to empty, hiding the flow.
    let olderEmpty = try OwnerVoiceCandidatesReply.decode(Data("{}".utf8))
    #expect(olderEmpty.isEmpty)

    // Lane 1 request body caps turns at 500 (`maxItems: 500`).
    let manyTurns = (0..<520).map { OwnerVoiceTurnInput(jobId: "00000000-0000-4000-8000-000000000001", turnIndex: $0) }
    let encodedBody = try ServerClient.encodeCandidatesBody(manyTurns)
    struct DecodedBody: Decodable { let turns: [OwnerVoiceTurnInput] }
    let decodedBody = try JSONDecoder().decode(DecodedBody.self, from: encodedBody)
    #expect(decodedBody.turns.count == 500)

    // Confirm request body passes the trimmed `{ jobId, turnIndex, start, end }` range back.
    let encodedConfirm = try ServerClient.encodeConfirmBody(
        jobId: "00000000-0000-4000-8000-000000000001", turnIndex: 2, start: 1.5, end: 5.25)
    struct DecodedConfirmBody: Decodable {
        let jobId: String
        let turnIndex: Int
        let start: Double
        let end: Double
    }
    let decodedConfirm = try JSONDecoder().decode(DecodedConfirmBody.self, from: encodedConfirm)
    #expect(decodedConfirm.jobId == "00000000-0000-4000-8000-000000000001")
    #expect(decodedConfirm.turnIndex == 2)
    #expect(decodedConfirm.start == 1.5)
    #expect(decodedConfirm.end == 5.25)

    // Lane 2 `read_hey_life_readiness` JSON shape: `{ observedAt, missedWakeTurns, wakes, provider, voiceServerReachable }`.
    let readinessJSON = #"""
        {
          "observedAt": "2026-12-21T12:00:00.000Z",
          "missedWakeTurns": [
            {"jobId": "00000000-0000-4000-8000-00000000000a", "turnIndex": 0, "at": "2026-12-20T10:00:00.000Z"},
            {"jobId": "00000000-0000-4000-8000-00000000000b", "turnIndex": 2, "at": "2026-12-19T14:30:00.000Z"}
          ],
          "wakes": {"verified": 4, "refusedForVoice": 3, "windowDays": 7},
          "provider": {"lastAnswerAt": "2026-12-21T11:55:00.000Z", "lastFailureAt": null},
          "voiceServerReachable": true
        }
        """#
    let turns = try OwnerVoiceReadinessTurns.decode(Data(readinessJSON.utf8))
    #expect(
        turns == [
            OwnerVoiceTurnInput(jobId: "00000000-0000-4000-8000-00000000000a", turnIndex: 0),
            OwnerVoiceTurnInput(jobId: "00000000-0000-4000-8000-00000000000b", turnIndex: 2),
        ])
    // Older host missing `missedWakeTurns` decodes cleanly to empty.
    #expect(try OwnerVoiceReadinessTurns.decode(Data("{}".utf8)).isEmpty)

    let fake: any MissedWakeTurnsSource = StaticMissedWakeTurns(turns)
    #expect(try await fake.readMissedWakeTurns() == turns)
}

@Test func confirmDecodingPreservesStateAndReasonForLogs() throws {
    let added = try JSONDecoder().decode(
        OwnerVoiceConfirmation.self, from: Data(#"{"state":"added","reason":null}"#.utf8))
    #expect(added.state == .added)
    #expect(added.reason == nil)

    for code in [
        "too_short", "overlap", "media", "quiet", "no_audio",
        "too_recent", "answered", "someone_else", "model_unavailable", "identity_unavailable",
    ] {
        let refused = try JSONDecoder().decode(
            OwnerVoiceConfirmation.self, from: Data(#"{"state":"refused","reason":"\#(code)"}"#.utf8))
        #expect(refused.state == .refused)
        #expect(refused.reason == code)
    }
}

@Test func clipSessionSkipsRefusalsSilentlyFiltersWordlessClipsAndRereadsEndState() throws {
    let words: [OwnerVoiceCandidate.Word] = [
        .init(text: "Hey", start: 0.0, end: 0.4),
        .init(text: "Life", start: 0.4, end: 0.9),
        .init(text: "check", start: 1.0, end: 1.5),
    ]
    let clips = (0..<5).map { i in
        OwnerVoiceCandidate(
            jobId: "00000000-0000-4000-8000-00000000000\(i)", turnIndex: i, start: 0, end: 4.0, day: "2026-12-20",
            words: words)
    }

    // Wordless clips passed directly into the session are dropped; never shown.
    let wordless = OwnerVoiceCandidate(
        jobId: "00000000-0000-4000-8000-000000000099", turnIndex: 0, start: 0, end: 4.0, day: "2026-12-20", words: [])
    let emptySession = OwnerVoiceClipSession(clips: [wordless], initialExemplars: 1)
    #expect(emptySession.clips.isEmpty)
    #expect(emptySession.currentClip == nil)
    #expect(emptySession.phase == .finished)

    var session = OwnerVoiceClipSession(clips: clips + [wordless], initialExemplars: 1)
    #expect(session.clips.count == 5)
    #expect(session.phase == .clip)
    #expect(session.currentClip == clips[0])
    #expect(session.progressLabel == "Clip 1 of 5")

    // Clip 0: "Me" -> confirmed & added.
    let first = session.beginConfirm()
    #expect(first == clips[0])
    #expect(session.phase == .confirming)
    let duplicate = session.beginConfirm()
    #expect(duplicate == nil)
    session.finishConfirm(OwnerVoiceConfirmation(state: .added, reason: nil))
    #expect(session.confirmedCount == 1)
    #expect(session.phase == .clip)
    #expect(session.currentClip == clips[1])

    // Clip 1: "Not me" -> hides clip, writes nothing, advances.
    session.markNotMe()
    #expect(session.confirmedCount == 1)
    #expect(session.currentClip == clips[2])

    // Clip 2: "Skip" -> writes nothing, advances.
    session.skip()
    #expect(session.confirmedCount == 1)
    #expect(session.currentClip == clips[3])

    // Clip 3: "Me" -> server refuses (race) -> skips silently to clip 4 without counting or showing an error screen.
    let fourth = session.beginConfirm()
    #expect(fourth == clips[3])
    session.finishConfirm(OwnerVoiceConfirmation(state: .refused, reason: "overlap"))
    #expect(session.confirmedCount == 1)
    #expect(session.phase == .clip)
    #expect(session.currentClip == clips[4])

    // Clip 4 (same conversation as clip 0): "Me" -> enters `.finishing` so sheet re-reads GET /owner-voice.
    // Server groups both clips into one conversation exemplar (2 total -> still learning, no counts shown).
    let fifth = session.beginConfirm()
    #expect(fifth == clips[4])
    session.finishConfirm(OwnerVoiceConfirmation(state: .added))
    #expect(session.confirmedCount == 2)
    #expect(session.phase == .finishing)
    session.applyFinalStatus(OwnerVoiceStatus(state: .ready, exemplars: 2))
    #expect(session.phase == .finished)
    #expect(session.totalExemplars == 2)
    #expect(!session.isReady)
    #expect(session.isStillLearning)
    #expect(session.endHeadline == "Life is still learning your voice.")
    #expect(session.endDetail == "When Life asks if a recording is yours, let it know.")

    // One source of truth: ready vs still-learning both come from the verified total, not this run's confirmations.
    // Starting at 2 and confirming 1 clip reaches verified total 3 -> Ready.
    var oneConfirmToReady = OwnerVoiceClipSession(clips: Array(clips.prefix(1)), initialExemplars: 2)
    let onlyClip = oneConfirmToReady.beginConfirm()
    #expect(onlyClip == clips[0])
    oneConfirmToReady.finishConfirm(OwnerVoiceConfirmation(state: .added))
    #expect(oneConfirmToReady.confirmedCount == 1)
    #expect(oneConfirmToReady.phase == .finishing)
    oneConfirmToReady.applyFinalStatus(OwnerVoiceStatus(state: .ready, exemplars: 3))
    #expect(oneConfirmToReady.phase == .finished)
    #expect(oneConfirmToReady.totalExemplars == 3)
    #expect(oneConfirmToReady.isReady)
    #expect(!oneConfirmToReady.isStillLearning)
    #expect(oneConfirmToReady.endHeadline == "Life knows your voice better.")
    #expect(oneConfirmToReady.endDetail == "Try saying “Hey Life” and asking a question.")

    // If final GET /owner-voice fails (nil) or omits exemplars, never show a count or claim anything was saved.
    var offlineEnd = OwnerVoiceClipSession(clips: Array(clips.prefix(3)), initialExemplars: 1)
    for _ in 0..<3 {
        let clip = offlineEnd.beginConfirm()
        #expect(clip != nil)
        offlineEnd.finishConfirm(OwnerVoiceConfirmation(state: .added))
    }
    #expect(offlineEnd.totalExemplars == nil)
    #expect(offlineEnd.phase == .finishing)
    offlineEnd.applyFinalStatus(nil)
    #expect(offlineEnd.phase == .finished)
    #expect(offlineEnd.totalExemplars == nil)
    #expect(!offlineEnd.isReady)
    #expect(offlineEnd.isStillLearning)
    #expect(offlineEnd.endHeadline == "Life is still learning your voice.")
    #expect(offlineEnd.endDetail == "When Life asks if a recording is yours, let it know.")

    // Request failure during confirm skips silently without counting; 0 confirmations goes straight to `.finished`
    // and never implies anything was saved.
    var failedConfirm = OwnerVoiceClipSession(clips: Array(clips.prefix(2)), initialExemplars: 1)
    let failedClip = failedConfirm.beginConfirm()
    #expect(failedClip == clips[0])
    failedConfirm.skipAfterFailure()
    #expect(failedConfirm.confirmedCount == 0)
    #expect(failedConfirm.currentClip == clips[1])
    failedConfirm.markNotMe()
    #expect(failedConfirm.phase == .finished)
    #expect(failedConfirm.totalExemplars == 1)
    #expect(!failedConfirm.isReady)
    #expect(failedConfirm.isStillLearning)
    #expect(failedConfirm.endHeadline == "Life is still learning your voice.")
    #expect(failedConfirm.endDetail == "When Life asks if a recording is yours, let it know.")
}

@Test func wakeSeedRequiresASeparateBoundedSaveOnThePairedComputer() throws {
    let client = ServerClient(server: { URL(string: "https://voice.test") }, token: { "test" })
    let clip = Data(repeating: 1, count: 1_048_576)
    let consent = "X-Wake-Seed-Consent"
    let read = try client.wakeSeedsRequest(sample: nil)
    #expect(read.httpMethod == "GET")
    #expect(read.value(forHTTPHeaderField: consent) == nil)
    #expect(try client.ownerVoiceRequest(sample: clip).value(forHTTPHeaderField: consent) == nil)
    let save = try client.wakeSeedsRequest(sample: clip)
    #expect(save.httpMethod == "POST")
    #expect(save.value(forHTTPHeaderField: consent) == "local-retain")
    #expect(save.value(forHTTPHeaderField: "Content-Type") == "audio/ogg")
    #expect(save.value(forHTTPHeaderField: "Authorization") == "Bearer test")
    #expect(save.url?.absoluteString == "https://voice.test/owner-voice/wake-seeds")
    for sample in [Data(), Data(repeating: 1, count: 1_048_577)] {
        #expect(throws: URLError.self) { try client.wakeSeedsRequest(sample: sample) }
    }
}

@Test func ownerVoiceDistinguishesARefusedRouteFromAConnectionProblem() throws {
    let url = try #require(URL(string: "https://voice.test/owner-voice"))
    for status in [401, 403, 404, 429, 502] {
        let reply = try #require(HTTPURLResponse(url: url, statusCode: status, httpVersion: nil, headerFields: nil))
        do {
            _ = try ServerClient.check(Data(), reply)
            Issue.record("A refused voice request must stay refused")
        } catch let error as ServerClient.ClientError {
            #expect(error.refusesVoiceSetup == (status == 403 || status == 404))
        }
    }
    #expect(!ServerClient.ClientError.notPaired.refusesVoiceSetup)
}

@Test func voiceInvitationRechecksAfterInstallationAndOffersForThinProfiles() {
    typealias Invitation = OwnerVoiceState.Invitation
    let reads: [OwnerVoiceState?] = [nil, .unavailable, .busy, .retry, .needed, .needed, .ready]
    #expect(
        reads.map { Invitation($0, skipped: false) } == [
            .waiting, .waiting, .waiting, .waiting, .offer, .offer, .hidden,
        ])
    #expect(reads.allSatisfy { Invitation($0, skipped: true) == .hidden })
    #expect(Invitation(OwnerVoiceState.unknown, skipped: false) == .hidden)

    // Thin profiles (exemplars < 3) re-offer; older hosts (exemplars == nil), >= 3, and unavailable do not.
    #expect(Invitation(OwnerVoiceStatus(state: .ready, exemplars: 1), skipped: false) == .offer)
    #expect(Invitation(OwnerVoiceStatus(state: .ready, exemplars: 2), skipped: false) == .offer)
    #expect(Invitation(OwnerVoiceStatus(state: .ready, exemplars: 3), skipped: false) == .hidden)
    #expect(Invitation(OwnerVoiceStatus(state: .ready, exemplars: nil), skipped: false) == .hidden)
    #expect(Invitation(OwnerVoiceStatus(state: .unavailable, exemplars: 0), skipped: false) == .waiting)
    #expect(Invitation(OwnerVoiceStatus(state: .ready, exemplars: 1), skipped: true) == .hidden)
}
