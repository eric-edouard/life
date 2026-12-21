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

private func makeTestClip(_ turnIndex: Int) -> OwnerVoiceCandidate {
    OwnerVoiceCandidate(
        jobId: validJobId,
        turnIndex: turnIndex,
        start: 1.0,
        end: 4.0,
        day: "2026-12-21",
        words: [.init(text: "Hey", start: 1.0, end: 1.4), .init(text: "Life", start: 1.5, end: 1.9)]
    )
}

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

@Test func exactCandidatesRequestSendsExactTrueCapsAt50AndDecodesUnavailable() async throws {
    let host = newHost()
    let capturedBody = Mutex<Data?>(nil)
    let capturedMethod = Mutex<String?>(nil)
    let capturedPath = Mutex<String?>(nil)
    let responseJSON = #"""
        {
          "candidates": [
            {
              "jobId": "\#(validJobId)",
              "turnIndex": 1,
              "start": 10.0,
              "end": 13.5,
              "day": "2026-12-21",
              "words": [{"text": "Hey", "start": 10.0, "end": 10.3}, {"text": "Life", "start": 10.35, "end": 10.7}]
            },
            {
              "jobId": "\#(secondJobId)",
              "turnIndex": 0,
              "start": 0.0,
              "end": 3.0,
              "day": "2026-12-21",
              "words": []
            }
          ],
          "unavailable": [
            {"jobId": "\#(secondJobId)", "turnIndex": 2}
          ]
        }
        """#
    let session = Stub.session(host: host) { seen in
        capturedMethod.withLock { $0 = seen.method }
        capturedPath.withLock { $0 = seen.url.path }
        capturedBody.withLock { $0 = seen.body }
        return .json(responseJSON)
    }
    let client = ServerClient(server: { URL(string: "https://\(host)") }, session: session, token: { "tok" })

    // Passing > 50 turns slices to 50 so the server's 50-turn exact cap never returns 400.
    let turns = (0..<65).map { OwnerVoiceTurnInput(jobId: validJobId, turnIndex: $0) }
    let reply = try await client.ownerVoiceExactCandidates(turns: turns)

    #expect(capturedMethod.withLock { $0 } == "POST")
    #expect(capturedPath.withLock { $0 } == "/owner-voice/candidates")
    struct SentBody: Decodable {
        let exact: Bool
        let turns: [OwnerVoiceTurnInput]
    }
    let body = try JSONDecoder().decode(SentBody.self, from: try #require(capturedBody.withLock { $0 }))
    #expect(body.exact == true)
    #expect(body.turns.count == OwnerVoiceExactCandidates.maxBatchSize)
    #expect(reply.candidates.count == 1)
    #expect(reply.candidates[0].jobId == validJobId)
    #expect(reply.candidates[0].turnIndex == 1)
    #expect(reply.unavailable == [OwnerVoiceTurnInput(jobId: secondJobId, turnIndex: 2)])

    // A missing `unavailable` field means no negatives.
    let withoutUnavailable = try OwnerVoiceExactCandidates.decode(Data(#"{"candidates":[]}"#.utf8))
    #expect(withoutUnavailable.isEmpty)
    #expect(withoutUnavailable.unavailable.isEmpty)
}

@MainActor
@Test func candidateBatcherChunksTo50CachesOnlyPositivesAndExplicitUnavailableAndRetriesOmittedTurns() async throws {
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
    let unavailableTurn = OwnerVoiceTurnInput(jobId: secondJobId, turnIndex: 0)
    let omittedTurn = OwnerVoiceTurnInput(jobId: secondJobId, turnIndex: 3)

    let fetch: @Sendable ([OwnerVoiceTurnInput]) async throws -> OwnerVoiceExactCandidates = { turns in
        let active = activeCount.withLock {
            $0 += 1
            return $0
        }
        maxActiveCount.withLock { $0 = max($0, active) }
        defer { activeCount.withLock { $0 -= 1 } }
        calls.withLock { $0.append(turns) }
        try? await Task.sleep(for: .milliseconds(20))
        let matched = turns.contains(where: { $0.jobId == validJobId && $0.turnIndex == 1 }) ? [validClip] : []
        let rejected = turns.contains(unavailableTurn) ? [unavailableTurn] : []
        return OwnerVoiceExactCandidates(candidates: matched, unavailable: rejected)
    }

    let firstTurns = [
        OwnerVoiceTurnInput(jobId: validJobId, turnIndex: 1),
        unavailableTurn,
        OwnerVoiceTurnInput(jobId: validJobId, turnIndex: 1),  // duplicate
    ]

    // First call sends one batched request with deduplicated turns; duplicate in-flight call is ignored;
    // newly arrived turn coalesces into one follow-up batch with max 1 request in flight.
    batcher.resolve(pairing: "server-a", turns: firstTurns, fetch: fetch)
    batcher.resolve(pairing: "server-a", turns: firstTurns, fetch: fetch)
    batcher.resolve(pairing: "server-a", turns: [omittedTurn], fetch: fetch)
    await batcher.waitForIdle()

    #expect(maxActiveCount.withLock { $0 } == 1)
    let recorded = calls.withLock { $0 }
    #expect(recorded.count == 2)
    #expect(recorded[0].count == 2)
    #expect(recorded[1] == [omittedTurn])

    // Playable candidate is cached; explicit `unavailable` is negatively cached; omitted turn is NOT cached.
    let resolved = try #require(batcher.candidate(pairing: "server-a", jobId: validJobId, turnIndex: 1))
    #expect(resolved.id == validClip.id)
    #expect(batcher.candidate(pairing: "server-a", jobId: secondJobId, turnIndex: 0) == nil)
    #expect(batcher.candidate(pairing: "server-a", jobId: secondJobId, turnIndex: 3) == nil)

    // Re-requesting all three skips cached positive + cached unavailable, and retries ONLY the omitted turn.
    batcher.resolve(pairing: "server-a", turns: firstTurns + [omittedTurn], fetch: fetch)
    await batcher.waitForIdle()
    #expect(calls.withLock { $0 }.count == 3)
    #expect(calls.withLock { $0 }[2] == [omittedTurn])

    // Switching pairing is isolated by `(pairing, jobId, turnIndex)`.
    #expect(batcher.candidate(pairing: "server-b", jobId: validJobId, turnIndex: 1) == nil)
    batcher.resolve(pairing: "server-b", turns: [OwnerVoiceTurnInput(jobId: validJobId, turnIndex: 1)], fetch: fetch)
    await batcher.waitForIdle()
    #expect(calls.withLock { $0 }.count == 4)
    #expect(batcher.candidate(pairing: "server-b", jobId: validJobId, turnIndex: 1)?.id == validClip.id)

    // Batches > 50 turns chunk into <= 50 sequentially with max 1 request in flight.
    let chunkCalls = Mutex<[Int]>([])
    let chunkBatcher = OwnerVoiceCandidateBatcher()
    let sixtyFiveTurns = (0..<65).map { OwnerVoiceTurnInput(jobId: validJobId, turnIndex: $0) }
    chunkBatcher.resolve(pairing: "server-c", turns: sixtyFiveTurns) { turns in
        chunkCalls.withLock { $0.append(turns.count) }
        return OwnerVoiceExactCandidates(candidates: [], unavailable: turns)
    }
    await chunkBatcher.waitForIdle()
    #expect(chunkCalls.withLock { $0 } == [50, 15])
    #expect(chunkBatcher.cachedCount == 65)
}

@MainActor
@Test func candidateBatcherNeverCachesErrorsOrEmptyExpiresNegativesInvalidatesAndBoundsLRU() async throws {
    let clock = Mutex(Date(timeIntervalSince1970: 1_797_862_620))
    let batcher = OwnerVoiceCandidateBatcher(capacity: 3, negativeTTL: 600, now: { clock.withLock { $0 } })
    let turn0 = OwnerVoiceTurnInput(jobId: validJobId, turnIndex: 0)
    let turn1 = OwnerVoiceTurnInput(jobId: validJobId, turnIndex: 1)
    let turn2 = OwnerVoiceTurnInput(jobId: validJobId, turnIndex: 2)
    let turn3 = OwnerVoiceTurnInput(jobId: validJobId, turnIndex: 3)

    // 1. Network error caches nothing and cools down retries for 5 seconds so rapid reconnects don't hammer.
    let errorAttempts = Mutex(0)
    batcher.resolve(pairing: "s", turns: [turn0]) { _ in
        errorAttempts.withLock { $0 += 1 }
        throw URLError(.notConnectedToInternet)
    }
    await batcher.waitForIdle()
    #expect(errorAttempts.withLock { $0 } == 1)
    #expect(batcher.cachedCount == 0)

    // Within the 5-second cooldown (at +4s): immediate retry is suppressed.
    clock.withLock { $0 = $0.addingTimeInterval(4) }
    batcher.resolve(pairing: "s", turns: [turn0]) { _ in
        errorAttempts.withLock { $0 += 1 }
        return OwnerVoiceExactCandidates(candidates: [makeTestClip(0)], unavailable: [])
    }
    await batcher.waitForIdle()
    #expect(errorAttempts.withLock { $0 } == 1)

    // 2. Once the 5-second cooldown elapses, retry runs; an empty response also caches nothing.
    clock.withLock { $0 = $0.addingTimeInterval(1) }
    let emptyAttempts = Mutex(0)
    batcher.resolve(pairing: "s", turns: [turn0]) { _ in
        emptyAttempts.withLock { $0 += 1 }
        return OwnerVoiceExactCandidates(candidates: [], unavailable: [])
    }
    await batcher.waitForIdle()
    #expect(emptyAttempts.withLock { $0 } == 1)
    #expect(batcher.cachedCount == 0)

    // 3. Explicit `unavailable` caches negative and expires after 10 minutes (600s).
    let ttlAttempts = Mutex(0)
    let fetchUnavailable: @Sendable ([OwnerVoiceTurnInput]) async throws -> OwnerVoiceExactCandidates = { turns in
        ttlAttempts.withLock { $0 += 1 }
        return OwnerVoiceExactCandidates(candidates: [], unavailable: turns)
    }
    batcher.resolve(pairing: "s", turns: [turn0], fetch: fetchUnavailable)
    await batcher.waitForIdle()
    #expect(ttlAttempts.withLock { $0 } == 1)
    #expect(batcher.cachedCount == 1)

    // At 599s: still cached (0 new requests).
    clock.withLock { $0 = $0.addingTimeInterval(599) }
    batcher.resolve(pairing: "s", turns: [turn0], fetch: fetchUnavailable)
    await batcher.waitForIdle()
    #expect(ttlAttempts.withLock { $0 } == 1)

    // At 600s: expired -> re-fetched.
    clock.withLock { $0 = $0.addingTimeInterval(1) }
    batcher.resolve(pairing: "s", turns: [turn0]) { _ in
        ttlAttempts.withLock { $0 += 1 }
        return OwnerVoiceExactCandidates(candidates: [makeTestClip(0)], unavailable: [])
    }
    await batcher.waitForIdle()
    #expect(ttlAttempts.withLock { $0 } == 2)
    #expect(batcher.candidate(pairing: "s", jobId: validJobId, turnIndex: 0)?.turnIndex == 0)

    // 4. `invalidate` clears a turn after confirm so it is no longer cached and can be re-queried.
    batcher.invalidate(pairing: "s", jobId: validJobId, turnIndex: 0)
    #expect(batcher.candidate(pairing: "s", jobId: validJobId, turnIndex: 0) == nil)
    #expect(batcher.cachedCount == 0)

    // 5. LRU bound (capacity: 3): touching turn0 keeps it alive when turn3 overflows and evicts turn1.
    batcher.resolve(pairing: "s", turns: [turn0, turn1, turn2]) { _ in
        OwnerVoiceExactCandidates(candidates: [makeTestClip(0), makeTestClip(1), makeTestClip(2)], unavailable: [])
    }
    await batcher.waitForIdle()
    #expect(batcher.cachedCount == 3)

    // Touch turn0 via candidate read so turn1 becomes least-recently-used.
    #expect(batcher.candidate(pairing: "s", jobId: validJobId, turnIndex: 0) != nil)

    batcher.resolve(pairing: "s", turns: [turn3]) { _ in
        OwnerVoiceExactCandidates(candidates: [makeTestClip(3)], unavailable: [])
    }
    await batcher.waitForIdle()
    #expect(batcher.cachedCount == 3)
    #expect(batcher.candidate(pairing: "s", jobId: validJobId, turnIndex: 0) != nil)
    #expect(batcher.candidate(pairing: "s", jobId: validJobId, turnIndex: 1) == nil)
    #expect(batcher.candidate(pairing: "s", jobId: validJobId, turnIndex: 2) != nil)
    #expect(batcher.candidate(pairing: "s", jobId: validJobId, turnIndex: 3) != nil)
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
