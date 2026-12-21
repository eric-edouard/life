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

@Test func confirmCopyMatchesDesignReviewAndRetriesOnceBeforeHidingQuietly() async {
    #expect(
        OwnerVoiceRecovery.refusalMessage
            == "Life couldn’t recognize your voice, so your request didn’t run. Say “Hey Life” and ask again.")
    #expect(OwnerVoiceRecovery.actionLabel == "That was me")
    #expect(OwnerVoiceRecovery.confirmPrompt == "Is this your voice? This helps Life recognize you next time.")
    #expect(OwnerVoiceRecovery.confirmButtonLabel == "Me")
    #expect(OwnerVoiceRecovery.addedMessage == "Life knows your voice better.")
    assertPlainCopy(OwnerVoiceRecovery.refusalMessage)
    assertPlainCopy(OwnerVoiceRecovery.confirmPrompt)
    assertPlainCopy(OwnerVoiceRecovery.addedMessage)

    // Transient first failure retries once automatically and succeeds on second attempt.
    let retryAttempts = Mutex(0)
    let recovered = await OwnerVoiceRecovery.confirmWithSingleRetry {
        let count = retryAttempts.withLock {
            $0 += 1
            return $0
        }
        if count == 1 {
            throw ServerClient.ClientError.server(status: 503, code: nil, message: "busy")
        }
        return OwnerVoiceConfirmation(state: .added)
    }
    #expect(retryAttempts.withLock { $0 } == 2)
    #expect(recovered == .added)
    #expect(recovered.resultMessage == "Life knows your voice better.")

    // Two consecutive failures hide quietly with no error text.
    let failAttempts = Mutex(0)
    let failedTwice = await OwnerVoiceRecovery.confirmWithSingleRetry {
        failAttempts.withLock { $0 += 1 }
        throw ServerClient.ClientError.server(status: 503, code: nil, message: "busy")
    }
    #expect(failAttempts.withLock { $0 } == 2)
    #expect(failedTwice == .hidden)
    #expect(failedTwice.resultMessage == nil)

    // Refused confirmation hides quietly without retrying or showing reason text.
    let refusedAttempts = Mutex(0)
    let refused = await OwnerVoiceRecovery.confirmWithSingleRetry {
        refusedAttempts.withLock { $0 += 1 }
        return OwnerVoiceConfirmation(state: .refused, reason: "overlap")
    }
    #expect(refusedAttempts.withLock { $0 } == 1)
    #expect(refused == .hidden)
    #expect(refused.resultMessage == nil)

    // 404 older host hides immediately without retrying.
    let oldHostAttempts = Mutex(0)
    let oldHost = await OwnerVoiceRecovery.confirmWithSingleRetry {
        oldHostAttempts.withLock { $0 += 1 }
        throw ServerClient.ClientError.server(status: 404, code: nil, message: "not found")
    }
    #expect(oldHostAttempts.withLock { $0 } == 1)
    #expect(oldHost == .hidden)
}

@Test func readinessCollapsesWhenReadyAndShowsOnlyFirstCurrentBlocker() throws {
    let now = Date(timeIntervalSince1970: 1_797_862_620)

    // Ready state: even with a historical provider failure timestamp and 1 missed wake out of 19, collapses to ready.
    let readyPayload = HeyLifeReadiness(
        observedAt: now,
        missedWakeTurns: [],
        wakes: .init(verified: 18, refusedForVoice: 1, windowDays: 7),
        provider: .init(lastAnswerAt: now.addingTimeInterval(-3600), lastFailureAt: now.addingTimeInterval(-900)),
        voiceServerReachable: true
    )
    let ready = try #require(
        HeyLifeReadinessModel(
            readiness: readyPayload,
            isPendantListening: true,
            isInstantFeedbackOn: true,
            didOptOutInstantFeedback: false,
            isAIAccountExpired: false
        ))
    #expect(ready.isReady)
    #expect(ready.blocker == nil)
    #expect(HeyLifeReadinessModel.readyHeadline == "Hey Life is ready")
    assertPlainCopy(HeyLifeReadinessModel.readyHeadline)

    // Deliberate opt-out of instant feedback is respected and never flagged as a blocker.
    let optedOut = try #require(
        HeyLifeReadinessModel(
            readiness: readyPayload,
            isPendantListening: true,
            isInstantFeedbackOn: false,
            didOptOutInstantFeedback: true,
            isAIAccountExpired: false
        ))
    #expect(optedOut.isReady)
    #expect(optedOut.blocker == nil)

    // Chain order: Pendant -> Instant feedback -> Computer -> Voice -> AI account expired.
    let allBlockedPayload = HeyLifeReadiness(
        observedAt: now,
        missedWakeTurns: [],
        wakes: .init(verified: 1, refusedForVoice: 3, windowDays: 7),
        provider: .init(lastAnswerAt: nil, lastFailureAt: now.addingTimeInterval(-900)),
        voiceServerReachable: false
    )

    let pendant = HeyLifeReadinessModel(
        readiness: allBlockedPayload,
        isPendantListening: false,
        isInstantFeedbackOn: false,
        didOptOutInstantFeedback: false,
        isAIAccountExpired: true
    )
    #expect(pendant?.blocker == .pendantDisconnected)
    #expect(pendant?.blocker?.message == "Bring your pendant closer to your phone.")
    #expect(pendant?.blocker?.actionTitle == nil)

    let feedback = HeyLifeReadinessModel(
        readiness: allBlockedPayload,
        isPendantListening: true,
        isInstantFeedbackOn: false,
        didOptOutInstantFeedback: false,
        isAIAccountExpired: true
    )
    #expect(feedback?.blocker == .instantFeedbackOff)
    #expect(feedback?.blocker?.message == "Turn on instant feedback to hear Life respond right away.")
    #expect(feedback?.blocker?.actionTitle == "Turn on")

    let computer = HeyLifeReadinessModel(
        readiness: allBlockedPayload,
        isPendantListening: true,
        isInstantFeedbackOn: true,
        didOptOutInstantFeedback: false,
        isAIAccountExpired: true
    )
    #expect(computer?.blocker == .computerUnreachable)
    #expect(computer?.blocker?.message == "Life can’t reach your computer. Reconnecting…")
    #expect(computer?.blocker?.actionTitle == nil)

    let voicePayload = HeyLifeReadiness(
        observedAt: now,
        missedWakeTurns: [],
        wakes: .init(verified: 1, refusedForVoice: 3, windowDays: 7),
        provider: .init(lastAnswerAt: nil, lastFailureAt: nil),
        voiceServerReachable: true
    )
    let voice = HeyLifeReadinessModel(
        readiness: voicePayload,
        isPendantListening: true,
        isInstantFeedbackOn: true,
        didOptOutInstantFeedback: false,
        isAIAccountExpired: true
    )
    #expect(voice?.blocker == .voiceOftenMissed)
    #expect(voice?.blocker?.message == "Help Life recognize your voice.")
    #expect(voice?.blocker?.actionTitle == "Review recordings")

    let aiExpired = HeyLifeReadinessModel(
        readiness: readyPayload,
        isPendantListening: true,
        isInstantFeedbackOn: true,
        didOptOutInstantFeedback: false,
        isAIAccountExpired: true
    )
    #expect(aiExpired?.blocker == .aiAccountExpired)
    #expect(aiExpired?.blocker?.message == "Sign in again on your computer to get answers.")
    #expect(aiExpired?.blocker?.actionTitle == nil)

    for blocker in HeyLifeReadinessModel.Blocker.allCases {
        assertPlainCopy(blocker.message)
        if let action = blocker.actionTitle { assertPlainCopy(action) }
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

@Test func aiAccountExpiredDetectsConfirmedSignInFailureOnly() throws {
    let workingJSON = #"""
        [
          {
            "id": "ai",
            "name": "AI",
            "icon": "claude",
            "privacy": "local",
            "group": "ai",
            "state": "working",
            "requirements": [{"kind": "sign_in", "done": true}]
          }
        ]
        """#
    let working = try JSONDecoder.wire.decode(IntegrationList.self, from: Data(workingJSON.utf8))
    #expect(!HeyLifeReadinessModel.isAIAccountExpired(integrations: working))

    let expiredJSON = #"""
        [
          {
            "id": "ai",
            "name": "AI",
            "icon": "claude",
            "privacy": "local",
            "group": "ai",
            "state": "waiting_on_user",
            "needsSignIn": true,
            "requirements": [{"kind": "sign_in", "done": false}]
          }
        ]
        """#
    let expired = try JSONDecoder.wire.decode(IntegrationList.self, from: Data(expiredJSON.utf8))
    #expect(HeyLifeReadinessModel.isAIAccountExpired(integrations: expired))
}
