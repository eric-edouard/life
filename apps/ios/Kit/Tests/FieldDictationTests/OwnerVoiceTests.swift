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

@Test func candidatesAndMissedWakeDecodingAreTolerantOfOldAndNewHostShapes() async throws {
    // Bare array of candidates, capped at 8.
    let items = (0..<10).map { i in
        #"{"jobId":"00000000-0000-4000-8000-00000000000\#(i)","turnIndex":\#(i),"start":1.0,"end":5.5,"day":"2026-12-20"}"#
    }.joined(separator: ",")
    let bare = try OwnerVoiceCandidatesReply.decode(Data("[\(items)]".utf8))
    #expect(bare.count == 8)
    #expect(bare[0].jobId == "00000000-0000-4000-8000-000000000000")
    #expect(bare[0].turnIndex == 0)
    #expect(bare[0].start == 1.0)
    #expect(bare[0].end == 5.5)
    #expect(bare[0].day == "2026-12-20")

    // Wrapped candidates object and older host missing fields.
    let wrapped = try OwnerVoiceCandidatesReply.decode(
        Data(#"{"candidates":[{"jobId":"job-1","turnIndex":2,"start":0,"end":3.2,"day":"2026-12-19"}]}"#.utf8))
    #expect(wrapped.count == 1)
    #expect(wrapped[0].jobId == "job-1")
    let olderEmpty = try OwnerVoiceCandidatesReply.decode(Data("{}".utf8))
    #expect(olderEmpty.isEmpty)

    // Missed wake turns: array, object with turns, missing `at`, and older host empty object.
    let bareTurns = try MissedWakeTurnsReply.decode(
        Data(#"[{"jobId":"job-a","turnIndex":0,"at":"2026-12-20T10:00:00Z"},{"jobId":"job-b","turnIndex":1}]"#.utf8))
    #expect(bareTurns.count == 2)
    #expect(bareTurns[0].jobId == "job-a")
    #expect(bareTurns[0].at != nil)
    #expect(bareTurns[1].at == nil)
    #expect(try MissedWakeTurnsReply.decode(Data("{}".utf8)).isEmpty)

    let fake: any MissedWakeTurnsSource = StaticMissedWakeTurns(bareTurns)
    #expect(try await fake.readMissedWakeTurns() == bareTurns)
}

@Test func confirmDecodingAndRefusalReasonsProducePlainDashFreeWords() throws {
    let added = try JSONDecoder().decode(
        OwnerVoiceConfirmation.self, from: Data(#"{"state":"added","reason":null,"exemplars":3}"#.utf8))
    #expect(added.state == .added)
    #expect(added.exemplars == 3)

    let refused = try JSONDecoder().decode(
        OwnerVoiceConfirmation.self, from: Data(#"{"state":"refused","reason":"too_recent"}"#.utf8))
    #expect(refused.state == .refused)
    #expect(refused.plainReason.contains("too recent"))
    #expect(!refused.plainReason.contains("—"))
    #expect(!refused.plainReason.contains("–"))
    #expect(!refused.plainReason.contains("%"))

    for code in [
        "overlap", "too_short", "media", "quiet_range", "no_audio", "model_mismatch", "already_answered",
        "unknown_code", nil,
    ] {
        let plain = OwnerVoiceConfirmation.plainWords(for: code)
        #expect(!plain.isEmpty)
        #expect(!plain.contains("—"))
        #expect(!plain.contains("–"))
        #expect(!plain.contains("%"))
        #expect(!plain.lowercased().contains("sorry"))
    }
}

@Test func clipSessionStateMachineHandlesMeNotMeSkipRefusalAndEndStates() throws {
    let clips = (0..<5).map { i in
        OwnerVoiceCandidate(
            jobId: "00000000-0000-4000-8000-00000000000\(i)", turnIndex: i, start: 0, end: 4.0, day: "2026-12-20")
    }
    var session = OwnerVoiceClipSession(clips: clips, initialExemplars: 1)
    #expect(session.phase == .clip)
    #expect(session.currentClip == clips[0])
    #expect(session.progressLabel == "Clip 1 of 5")

    // Clip 0: "Me" -> confirmed & added.
    let first = session.beginConfirm()
    #expect(first == clips[0])
    #expect(session.phase == .confirming)
    // Duplicate beginConfirm while confirming is ignored.
    let duplicate = session.beginConfirm()
    #expect(duplicate == nil)
    session.finishConfirm(OwnerVoiceConfirmation(state: .added, reason: nil, exemplars: 2))
    #expect(session.confirmedCount == 1)
    #expect(session.totalExemplars == 2)
    #expect(session.phase == .clip)
    #expect(session.currentClip == clips[1])

    // Clip 1: "Not me" -> hides clip, writes nothing, advances.
    session.markNotMe()
    #expect(session.confirmedCount == 1)
    #expect(session.totalExemplars == 2)
    #expect(session.currentClip == clips[2])

    // Clip 2: "Skip" -> writes nothing, advances.
    session.skip()
    #expect(session.confirmedCount == 1)
    #expect(session.totalExemplars == 2)
    #expect(session.currentClip == clips[3])

    // Clip 3: "Me" -> server refuses -> stays on refusal until Next.
    let fourth = session.beginConfirm()
    #expect(fourth == clips[3])
    session.finishConfirm(OwnerVoiceConfirmation(state: .refused, reason: "overlap"))
    guard case .refused(let reason) = session.phase else {
        Issue.record("Expected refused phase")
        return
    }
    #expect(reason.contains("More than one voice"))
    #expect(session.confirmedCount == 1)
    #expect(session.hasMoreClips)
    session.advanceAfterRefusal()
    #expect(session.phase == .clip)
    #expect(session.currentClip == clips[4])

    // Clip 4: "Me" -> added without explicit exemplars increments totalExemplars, finishes.
    let fifth = session.beginConfirm()
    #expect(fifth == clips[4])
    session.finishConfirm(OwnerVoiceConfirmation(state: .added))
    #expect(session.confirmedCount == 2)
    #expect(session.totalExemplars == 3)
    #expect(session.phase == .finished)
    #expect(session.endHeadline == "Life now has 3 samples of your voice.")
    // Fewer than 3 confirmed in session -> shows still-learning line.
    #expect(session.isStillLearning)
    #expect(session.endDetail == "Life is still learning your voice. Confirm a request when it asks.")

    // Session with 3 confirmed clips hides the still-learning detail.
    var readySession = OwnerVoiceClipSession(clips: Array(clips.prefix(3)), initialExemplars: 1)
    for _ in 0..<3 {
        let clip = readySession.beginConfirm()
        #expect(clip != nil)
        readySession.finishConfirm(OwnerVoiceConfirmation(state: .added))
    }
    #expect(readySession.phase == .finished)
    #expect(readySession.totalExemplars == 4)
    #expect(readySession.endHeadline == "Life now has 4 samples of your voice.")
    #expect(!readySession.isStillLearning)
    #expect(readySession.endDetail == nil)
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
