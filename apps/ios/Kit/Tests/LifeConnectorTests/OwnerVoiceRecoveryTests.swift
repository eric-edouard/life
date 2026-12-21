import Foundation
import LifeReadState
import LifeTransport
import LifeWire
import ServerAPI
import Synchronization
import Testing
import Wire

private let validJobId = "00000000-0000-4000-8000-000000000099"
private let secondJobId = "00000000-0000-4000-8000-000000000100"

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

@MainActor
@Test func candidateBatcherSendsOneBatchedRequestCachesByPairingAndLimitsInFlightToOne() async throws {
    let batcher = OwnerVoiceCandidateBatcher()
    let calls = Mutex<[[OwnerVoiceTurnInput]]>([])
    let activeCount = Mutex(0)
    let maxActiveCount = Mutex(0)

    let validClip = OwnerVoiceCandidate(
        jobId: validJobId,
        turnIndex: 1,
        start: 10.0,
        end: 13.5,
        day: "2026-12-21",
        words: [
            .init(text: "Hey", start: 10.0, end: 10.3),
            .init(text: "Life", start: 10.35, end: 10.7),
        ]
    )
    let wordlessClip = OwnerVoiceCandidate(
        jobId: secondJobId,
        turnIndex: 0,
        start: 0.0,
        end: 4.0,
        day: "2026-12-21",
        words: []
    )

    let fetch: @Sendable ([OwnerVoiceTurnInput]) async throws -> [OwnerVoiceCandidate] = { turns in
        let active = activeCount.withLock {
            $0 += 1
            return $0
        }
        maxActiveCount.withLock { $0 = max($0, active) }
        defer { activeCount.withLock { $0 -= 1 } }
        calls.withLock { $0.append(turns) }
        try? await Task.sleep(for: .milliseconds(25))
        return [validClip, wordlessClip]
    }

    let firstTurns = [
        OwnerVoiceTurnInput(jobId: validJobId, turnIndex: 1),
        OwnerVoiceTurnInput(jobId: secondJobId, turnIndex: 0),
        OwnerVoiceTurnInput(jobId: validJobId, turnIndex: 1),  // duplicate
    ]

    // First call sends one batched request with deduplicated turns.
    batcher.resolve(pairing: "server-a", turns: firstTurns, fetch: fetch)
    // A second call arriving while the first is in flight coalesces rather than starting a concurrent request.
    batcher.resolve(
        pairing: "server-a",
        turns: [OwnerVoiceTurnInput(jobId: secondJobId, turnIndex: 3)],
        fetch: fetch
    )
    await batcher.waitForIdle()

    #expect(maxActiveCount.withLock { $0 } == 1)
    let recorded = calls.withLock { $0 }
    #expect(recorded.count == 2)
    #expect(recorded[0].count == 2)
    #expect(recorded[1] == [OwnerVoiceTurnInput(jobId: secondJobId, turnIndex: 3)])

    // Playable candidate is cached; wordless clip and missing turn are negatively cached.
    let resolved = try #require(batcher.candidate(pairing: "server-a", jobId: validJobId, turnIndex: 1))
    #expect(resolved.id == validClip.id)
    #expect(batcher.candidate(pairing: "server-a", jobId: secondJobId, turnIndex: 0) == nil)
    #expect(batcher.candidate(pairing: "server-a", jobId: secondJobId, turnIndex: 3) == nil)

    // Re-requesting already-cached turns (both positive and negative) fires zero network calls.
    batcher.resolve(
        pairing: "server-a",
        turns: firstTurns + [OwnerVoiceTurnInput(jobId: secondJobId, turnIndex: 3)],
        fetch: fetch
    )
    await batcher.waitForIdle()
    #expect(calls.withLock { $0 }.count == 2)

    // Switching pairing is isolated by `(pairing, jobId, turnIndex)` and issues one fresh batch.
    #expect(batcher.candidate(pairing: "server-b", jobId: validJobId, turnIndex: 1) == nil)
    batcher.resolve(pairing: "server-b", turns: [OwnerVoiceTurnInput(jobId: validJobId, turnIndex: 1)], fetch: fetch)
    await batcher.waitForIdle()
    #expect(calls.withLock { $0 }.count == 3)
    #expect(batcher.candidate(pairing: "server-b", jobId: validJobId, turnIndex: 1)?.id == validClip.id)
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

@Test func readinessCollapsesWhenReadyNeverFlagsPausedPendantAndShowsFirstCurrentBlocker() throws {
    let now = Date(timeIntervalSince1970: 1_797_862_620)

    // Ready state: even with a historical provider failure timestamp and 1 missed wake out of 19, collapses to ready.
    // A deliberately paused pendant passes `isPendantDisconnected: false` and is never flagged.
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
            isPendantDisconnected: false,
            isAIAccountExpired: false
        ))
    #expect(ready.isReady)
    #expect(ready.blocker == nil)
    #expect(HeyLifeReadinessModel.readyHeadline == "Hey Life is ready")
    assertPlainCopy(HeyLifeReadinessModel.readyHeadline)

    // Chain order: Pendant disconnected -> Computer unreachable -> Voice often missed -> AI account expired.
    let allBlockedPayload = HeyLifeReadiness(
        observedAt: now,
        missedWakeTurns: [],
        wakes: .init(verified: 1, refusedForVoice: 3, windowDays: 7),
        provider: .init(lastAnswerAt: nil, lastFailureAt: now.addingTimeInterval(-900)),
        voiceServerReachable: false
    )

    let pendant = HeyLifeReadinessModel(
        readiness: allBlockedPayload,
        isPendantDisconnected: true,
        isAIAccountExpired: true
    )
    #expect(pendant?.blocker == .pendantDisconnected)
    #expect(pendant?.blocker?.message == "Bring your pendant closer to your phone.")
    #expect(pendant?.blocker?.actionTitle == nil)

    let computer = HeyLifeReadinessModel(
        readiness: allBlockedPayload,
        isPendantDisconnected: false,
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
        isPendantDisconnected: false,
        isAIAccountExpired: true
    )
    #expect(voice?.blocker == .voiceOftenMissed)
    #expect(voice?.blocker?.message == "Help Life recognize your voice.")
    #expect(voice?.blocker?.actionTitle == "Review recordings")

    let aiExpired = HeyLifeReadinessModel(
        readiness: readyPayload,
        isPendantDisconnected: false,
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
    #expect(HeyLifeReadinessModel(readiness: nil, isPendantDisconnected: false) == nil)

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
    #expect(HeyLifeReadinessModel(readiness: loaded, isPendantDisconnected: false) == nil)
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
