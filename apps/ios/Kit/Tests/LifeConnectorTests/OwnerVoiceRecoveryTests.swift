import Foundation
import LifeReadState
import LifeTransport
import LifeWire
import ServerAPI
import Synchronization
import Testing
import Wire

private let validJobId = "00000000-0000-4000-8000-000000000099"

private func assertPlainCopy(_ text: String, sourceLocation: SourceLocation = #_sourceLocation) {
    #expect(!text.isEmpty, sourceLocation: sourceLocation)
    #expect(!text.contains("—"), sourceLocation: sourceLocation)
    #expect(!text.contains("–"), sourceLocation: sourceLocation)
    #expect(!text.contains("%"), sourceLocation: sourceLocation)
    let lower = text.lowercased()
    #expect(!lower.contains("sorry"), sourceLocation: sourceLocation)
    #expect(!lower.contains("apolog"), sourceLocation: sourceLocation)
}

@Test func spokenRefusalVisibilityRequiresValidTurnRefAndFailedUnansweredEntry() {
    #expect(
        OwnerVoiceRecovery.canConfirmSpokenRefusal(
            isFailed: true, hasAnswer: false, jobId: validJobId, turnIndex: 0, isHostSupported: true))
    #expect(
        OwnerVoiceRecovery.canConfirmSpokenRefusal(
            isFailed: true, hasAnswer: false, jobId: validJobId, turnIndex: 4, isHostSupported: true))

    // Hidden when turn ref is absent (non-voice refusal or older host).
    #expect(
        !OwnerVoiceRecovery.canConfirmSpokenRefusal(
            isFailed: true, hasAnswer: false, jobId: nil, turnIndex: nil, isHostSupported: true))
    #expect(
        !OwnerVoiceRecovery.canConfirmSpokenRefusal(
            isFailed: true, hasAnswer: false, jobId: validJobId, turnIndex: nil, isHostSupported: true))

    // Hidden when jobId is malformed or turnIndex is negative.
    #expect(
        !OwnerVoiceRecovery.canConfirmSpokenRefusal(
            isFailed: true, hasAnswer: false, jobId: "not-a-uuid", turnIndex: 0, isHostSupported: true))
    #expect(
        !OwnerVoiceRecovery.canConfirmSpokenRefusal(
            isFailed: true, hasAnswer: false, jobId: validJobId, turnIndex: -1, isHostSupported: true))

    // Hidden when entry already has an answer, did not fail, or host is unsupported.
    #expect(
        !OwnerVoiceRecovery.canConfirmSpokenRefusal(
            isFailed: true, hasAnswer: true, jobId: validJobId, turnIndex: 0, isHostSupported: true))
    #expect(
        !OwnerVoiceRecovery.canConfirmSpokenRefusal(
            isFailed: false, hasAnswer: false, jobId: validJobId, turnIndex: 0, isHostSupported: true))
    #expect(
        !OwnerVoiceRecovery.canConfirmSpokenRefusal(
            isFailed: true, hasAnswer: false, jobId: validJobId, turnIndex: 0, isHostSupported: false))
}

@Test func pendantInlineActionShowsOnlyForOwnerGuesses() {
    let maybeYou = LatestTurns.Speaker(.guess, voice: "owner", name: "Eli", isOwner: true, match: 0.56)
    let maybeOther = LatestTurns.Speaker(.guess, voice: "nadia", name: "Nadia", isOwner: false, match: 0.62)
    let recognizedYou = LatestTurns.Speaker(.recognized, voice: "owner", name: "Eli", isOwner: true, match: 0.91)
    let namedYou = LatestTurns.Speaker(.named, voice: "owner", name: "Eli", isOwner: true)
    let unmatched = LatestTurns.Speaker(.unmatched, voice: "v1", isOwner: false)
    let pending = LatestTurns.Speaker(.pending, voice: "v2", isOwner: false)
    let tooShort = LatestTurns.Speaker(.tooShort, voice: "v3", isOwner: false)

    #expect(OwnerVoiceRecovery.canConfirm(speaker: maybeYou))
    #expect(!OwnerVoiceRecovery.canConfirm(speaker: maybeOther))
    #expect(!OwnerVoiceRecovery.canConfirm(speaker: recognizedYou))
    #expect(!OwnerVoiceRecovery.canConfirm(speaker: namedYou))
    #expect(!OwnerVoiceRecovery.canConfirm(speaker: unmatched))
    #expect(!OwnerVoiceRecovery.canConfirm(speaker: pending))
    #expect(!OwnerVoiceRecovery.canConfirm(speaker: tooShort))
}

@Test func candidatePreValidationDecodesCleanClipsWordsAndHidesUnplayableOrMissing() async throws {
    let host = newHost()
    let seenBodies = Mutex<[Data]>([])
    let candidateJSON = #"""
        {
          "candidates": [
            {
              "jobId": "00000000-0000-4000-8000-000000000099",
              "turnIndex": 2,
              "start": 10.0,
              "end": 13.8,
              "day": "2026-12-21",
              "words": [
                {"text": "Hey", "start": 10.0, "end": 10.3},
                {"text": "Life,", "start": 10.35, "end": 10.7},
                {"text": "check", "start": 10.8, "end": 11.2},
                {"text": "tomorrow.", "start": 11.25, "end": 11.9}
              ]
            }
          ]
        }
        """#
    let session = Stub.session(host: host) { request in
        seenBodies.withLock { $0.append(request.body) }
        if request.url.path == "/voice/owner-voice/candidates" {
            return .json(candidateJSON)
        }
        if request.url.path == "/voice/owner-voice/confirm" {
            return .json(#"{"state":"added"}"#)
        }
        return .json("{}", status: 404)
    }
    let serverURL = try #require(URL(string: "https://\(host)/voice"))
    let client = ServerClient(server: { serverURL }, session: session, token: { "dev-token" })

    // Matching candidate decodes clean-clips word objects into Wire TimedWords covering the whole text.
    let clip = try #require(await client.ownerVoiceRecoveryCandidate(jobId: validJobId, turnIndex: 2))
    #expect(clip.isPlayable)
    #expect(clip.text == "Hey Life, check tomorrow.")
    let ranges = try #require(clip.timedWords.ranges(in: clip.text))
    #expect(ranges.count == 4)
    #expect(clip.timedWords.spokenIndex(at: 0) == 0)
    #expect(clip.timedWords.spokenIndex(at: 850) == 2)

    // Non-matching turn index returns nil (no action shown).
    let missing = await client.ownerVoiceRecoveryCandidate(jobId: validJobId, turnIndex: 7)
    #expect(missing == nil)

    // Confirm sends `{ jobId, turnIndex, start, end }`.
    let reply = try await client.confirmOwnerVoiceSpan(
        jobId: clip.jobId, turnIndex: clip.turnIndex, start: clip.start, end: clip.end)
    #expect(reply.state == .added)

    struct ConfirmBody: Decodable {
        let jobId: String
        let turnIndex: Int
        let start: Double
        let end: Double
    }
    let bodies = seenBodies.withLock { $0 }
    let confirmPayload = try JSONDecoder().decode(ConfirmBody.self, from: try #require(bodies.last))
    #expect(confirmPayload.jobId == validJobId)
    #expect(confirmPayload.turnIndex == 2)
    #expect(confirmPayload.start == 10.0)
    #expect(confirmPayload.end == 13.8)
}

@Test func candidateWithoutWordsNeverShowsBarePlayButton() async throws {
    let host = newHost()
    let session = Stub.session(host: host) { request in
        if request.url.path == "/voice/owner-voice/candidates" {
            return .json(
                #"{"candidates":[{"jobId":"00000000-0000-4000-8000-000000000099","turnIndex":0,"start":0,"end":4,"day":"2026-12-21"}]}"#
            )
        }
        return .json(#"{"error":"not_found","message":"no such turn"}"#, status: 404)
    }
    let serverURL = try #require(URL(string: "https://\(host)/voice"))
    let client = ServerClient(server: { serverURL }, session: session, token: { "dev-token" })

    // No words on candidate and 404 from /turns/clip -> returns nil (never a bare play button).
    let clip = await client.ownerVoiceRecoveryCandidate(jobId: validJobId, turnIndex: 0)
    #expect(clip == nil)
}

@Test func confirmOutcomeShowsSuccessLineAndHidesQuietlyOnRefusalOrError() {
    let added = OwnerVoiceRecovery.state(for: OwnerVoiceConfirmation(state: .added))
    #expect(added == .added)
    #expect(
        added.resultMessage
            == "Thanks. Life will know your voice better next time. Say “Hey Life” again to ask.")
    assertPlainCopy(added.resultMessage ?? "")

    // Rare refused confirm hides quietly with no reason text shown to the user.
    let reasons = [
        "too_short", "overlap", "media", "quiet", "no_audio",
        "too_recent", "answered", "someone_else", "model_unavailable", "identity_unavailable",
    ]
    for reason in reasons {
        let state = OwnerVoiceRecovery.state(for: OwnerVoiceConfirmation(state: .refused, reason: reason))
        #expect(state == .hidden)
        #expect(state.resultMessage == nil)
    }

    // Transport and older-host errors also hide quietly with no unactionable error box.
    #expect(
        OwnerVoiceRecovery.state(for: ServerClient.ClientError.server(status: 404, code: nil, message: "not found"))
            == .hidden)
    #expect(
        OwnerVoiceRecovery.state(for: ServerClient.ClientError.server(status: 503, code: nil, message: "busy"))
            == .hidden)
}

@Test func readinessHeadlineFollowsChainOrderAndNeverUsesPercentages() throws {
    let now = Date(timeIntervalSince1970: 1_797_862_620)
    let utc = TimeZone(identifier: "UTC") ?? .gmt

    let healthyReadiness = HeyLifeReadiness(
        observedAt: now,
        missedWakeTurns: [],
        wakes: .init(verified: 18, refusedForVoice: 1, windowDays: 7),
        provider: .init(lastAnswerAt: now.addingTimeInterval(-240), lastFailureAt: nil),
        voiceServerReachable: true
    )

    let ready = try #require(
        HeyLifeReadinessModel(
            readiness: healthyReadiness,
            isPendantListening: true,
            isInstantFeedbackOn: true,
            now: now,
            timeZone: utc
        ))
    #expect(ready.isReady == true)
    #expect(ready.headline == "Hey Life is ready")
    #expect(ready.rows.map(\.id) == [.pendant, .instantFeedback, .computer, .voice, .aiAccount])
    #expect(ready.rows[0].detail == "Listening")
    #expect(ready.rows[1].detail == "On")
    #expect(ready.rows[2].detail == "Writing down your words")
    #expect(ready.rows[3].detail == "Recognized 18 of 19 requests this week")
    #expect(ready.rows[4].detail == "Answered 4 minutes ago")
    assertPlainCopy(ready.headline)
    for row in ready.rows { assertPlainCopy(row.detail) }

    // All failing -> Pendant wins first in chain order.
    let allBadReadiness = HeyLifeReadiness(
        observedAt: now,
        missedWakeTurns: [],
        wakes: .init(verified: 1, refusedForVoice: 3, windowDays: 7),
        provider: .init(lastAnswerAt: now.addingTimeInterval(-3600), lastFailureAt: now.addingTimeInterval(-900)),
        voiceServerReachable: false
    )
    let firstPendant = HeyLifeReadinessModel(
        readiness: allBadReadiness, isPendantListening: false, isInstantFeedbackOn: false, now: now, timeZone: utc)
    #expect(firstPendant?.headline == "Hey Life needs attention: Pendant")
    #expect(firstPendant?.rows[0].detail == "Disconnected")

    // Pendant ok -> Instant feedback wins.
    let firstFeedback = HeyLifeReadinessModel(
        readiness: allBadReadiness, isPendantListening: true, isInstantFeedbackOn: false, now: now, timeZone: utc)
    #expect(firstFeedback?.headline == "Hey Life needs attention: Instant feedback")
    #expect(firstFeedback?.rows[1].detail == "Off")

    // Pendant + Feedback ok -> Your computer wins.
    let firstComputer = HeyLifeReadinessModel(
        readiness: allBadReadiness, isPendantListening: true, isInstantFeedbackOn: true, now: now, timeZone: utc)
    #expect(firstComputer?.headline == "Hey Life needs attention: Your computer")
    #expect(firstComputer?.rows[2].detail == "Not answering")

    // Pendant + Feedback + Computer ok -> Your voice wins.
    let voiceAndAIBad = HeyLifeReadiness(
        observedAt: now,
        missedWakeTurns: [],
        wakes: .init(verified: 1, refusedForVoice: 3, windowDays: 7),
        provider: .init(lastAnswerAt: now.addingTimeInterval(-3600), lastFailureAt: now.addingTimeInterval(-900)),
        voiceServerReachable: true
    )
    let firstVoice = HeyLifeReadinessModel(
        readiness: voiceAndAIBad, isPendantListening: true, isInstantFeedbackOn: true, now: now, timeZone: utc)
    #expect(firstVoice?.headline == "Hey Life needs attention: Your voice")
    #expect(firstVoice?.rows[3].detail == "Recognized 1 of 4 requests this week")

    // Only AI account failing -> AI account wins.
    let onlyAIBad = HeyLifeReadiness(
        observedAt: now,
        missedWakeTurns: [],
        wakes: .init(verified: 0, refusedForVoice: 0, windowDays: 7),
        provider: .init(lastAnswerAt: nil, lastFailureAt: now.addingTimeInterval(-900)),
        voiceServerReachable: true
    )
    let firstAI = HeyLifeReadinessModel(
        readiness: onlyAIBad, isPendantListening: true, isInstantFeedbackOn: true, now: now, timeZone: utc)
    #expect(firstAI?.headline == "Hey Life needs attention: AI account")
    #expect(firstAI?.rows[3].detail == "No requests this week")
    #expect(firstAI?.rows[3].isFailing == false)
    #expect(firstAI?.rows[4].isFailing == true)
    #expect(firstAI?.rows[4].detail.hasPrefix("Didn’t answer at ") == true)
    #expect(firstAI?.rows[4].detail.hasSuffix(". Check it on your computer.") == true)
    if let firstAI {
        assertPlainCopy(firstAI.headline)
        for row in firstAI.rows { assertPlainCopy(row.detail) }
    }
}

@Test func readinessHidesOnOlderHostsWithoutTool() async {
    #expect(
        HeyLifeReadinessModel(
            readiness: nil, isPendantListening: true, isInstantFeedbackOn: true) == nil)

    let host = newHost()
    let session = Stub.session(host: host) { _ in
        .json(#"{"jsonrpc":"2.0","id":1,"error":{"code":-32601,"message":"Unknown tool"}}"#)
    }
    let lifeSession = LifeSession(
        store: MemoryStore(credentials(host: host, access: "access-1")),
        oauth: LifeOAuth(session: session, now: { epoch }), now: { epoch })
    let api = MCPLifeAPI(client: MCPClient(session: lifeSession, urlSession: session))

    let loaded = await HeyLifeReadinessModel.load(using: api)
    #expect(loaded == nil)
    #expect(
        HeyLifeReadinessModel(
            readiness: loaded, isPendantListening: true, isInstantFeedbackOn: true) == nil)
}

@Test func readinessRelativeTimeAndNoAnswersYetStayClean() {
    let now = Date(timeIntervalSince1970: 1_797_862_620)
    #expect(HeyLifeReadinessModel.relativeTime(from: now.addingTimeInterval(-20), to: now) == "just now")
    #expect(HeyLifeReadinessModel.relativeTime(from: now.addingTimeInterval(-60), to: now) == "1 minute ago")
    #expect(HeyLifeReadinessModel.relativeTime(from: now.addingTimeInterval(-240), to: now) == "4 minutes ago")
    #expect(HeyLifeReadinessModel.relativeTime(from: now.addingTimeInterval(-3600), to: now) == "1 hour ago")
    #expect(HeyLifeReadinessModel.relativeTime(from: now.addingTimeInterval(-7200), to: now) == "2 hours ago")
    #expect(HeyLifeReadinessModel.relativeTime(from: now.addingTimeInterval(-86_400), to: now) == "1 day ago")
    #expect(HeyLifeReadinessModel.relativeTime(from: now.addingTimeInterval(-172_800), to: now) == "2 days ago")

    let fresh = HeyLifeReadiness(
        observedAt: now,
        missedWakeTurns: [],
        wakes: .init(verified: 0, refusedForVoice: 0, windowDays: 7),
        provider: .init(lastAnswerAt: nil, lastFailureAt: nil),
        voiceServerReachable: true
    )
    let model = HeyLifeReadinessModel(
        readiness: fresh, isPendantListening: true, isInstantFeedbackOn: true, now: now)
    #expect(model?.isReady == true)
    #expect(model?.rows[3].detail == "No requests this week")
    #expect(model?.rows[4].detail == "No answers yet")
}
