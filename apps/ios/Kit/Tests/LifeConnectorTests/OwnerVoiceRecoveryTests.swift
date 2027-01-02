import Foundation
import Glance
import LifeReadState
import LifeThreadState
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
            isFailed: true, hasAnswer: false, jobId: validJobId, turnIndex: 0, isHostSupported: true,
            failure: ""))
    #expect(
        OwnerVoiceRecovery.canConfirmSpokenRefusal(
            isFailed: true, hasAnswer: false, jobId: validJobId, turnIndex: 4, isHostSupported: true,
            failure: ""))

    // Hidden when turn ref is absent (non-voice refusal or older host).
    #expect(
        !OwnerVoiceRecovery.canConfirmSpokenRefusal(
            isFailed: true, hasAnswer: false, jobId: nil, turnIndex: nil, isHostSupported: true,
            failure: ""))
    #expect(
        !OwnerVoiceRecovery.canConfirmSpokenRefusal(
            isFailed: true, hasAnswer: false, jobId: validJobId, turnIndex: nil, isHostSupported: true,
            failure: ""))

    // Hidden when jobId is malformed or turnIndex is negative.
    #expect(
        !OwnerVoiceRecovery.canConfirmSpokenRefusal(
            isFailed: true, hasAnswer: false, jobId: "not-a-uuid", turnIndex: 0, isHostSupported: true,
            failure: ""))
    #expect(
        !OwnerVoiceRecovery.canConfirmSpokenRefusal(
            isFailed: true, hasAnswer: false, jobId: validJobId, turnIndex: -1, isHostSupported: true,
            failure: ""))

    // Hidden when entry already has an answer, did not fail, or host is unsupported.
    #expect(
        !OwnerVoiceRecovery.canConfirmSpokenRefusal(
            isFailed: true, hasAnswer: true, jobId: validJobId, turnIndex: 0, isHostSupported: true,
            failure: ""))
    #expect(
        !OwnerVoiceRecovery.canConfirmSpokenRefusal(
            isFailed: false, hasAnswer: false, jobId: validJobId, turnIndex: 0, isHostSupported: true,
            failure: ""))
    #expect(
        !OwnerVoiceRecovery.canConfirmSpokenRefusal(
            isFailed: true, hasAnswer: false, jobId: validJobId, turnIndex: 0, isHostSupported: false,
            failure: ""))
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
            == "Life didn’t recognize your voice. Say “Hey Life” to try again.")
    #expect(OwnerVoiceRecovery.actionLabel == "That was me")
    #expect(OwnerVoiceRecovery.confirmPrompt == "Is this you?")
    #expect(OwnerVoiceRecovery.confirmButtonLabel == "Me")
    #expect(OwnerVoiceRecovery.addedMessage == "Voice updated")
    #expect(
        OwnerVoiceRecovery.isSpokenVoiceRefusal(
            isFailed: true, hasAnswer: false, hasTurn: true, failure: OwnerVoiceRecovery.refusalMessage))
    #expect(
        !OwnerVoiceRecovery.isSpokenVoiceRefusal(
            isFailed: true, hasAnswer: false, hasTurn: true, failure: HeyLifePresentation.spokenNoRequestLine))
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
    #expect(recovered.resultMessage == "Voice updated")

    // Two consecutive failures offer the pill again, with no error text.
    let failAttempts = Mutex(0)
    let failedTwice = await OwnerVoiceRecovery.confirmWithSingleRetry {
        failAttempts.withLock { $0 += 1 }
        throw ServerClient.ClientError.server(status: 503, code: nil, message: "busy")
    }
    #expect(failAttempts.withLock { $0 } == 2)
    #expect(failedTwice == .ready)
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

/// Every line Life says or said for a voice: none of them may bring the offer, only its flag.
@MainActor @Test func onlyLifesFlagAndAVoiceKnownMissingOfferRecording() throws {
    let lines = [
        "Life didn’t know your voice yet, so it did nothing.", OwnerVoiceRecovery.refusalMessage,
        "Life couldn’t check your voice. Say “Hey Life” to try again.",
        "Life doesn’t know your voice yet. Teach it in Life’s setup on your computer.",
    ]
    func flag(_ line: String, _ more: String) throws -> Bool? {
        let json =
            #"{"id":5,"at":"2026-01-01T10:00:00Z","words":"Hi","error":"\#(line)","handed":[],"refs":[],"reactions":[]\#(more)}"#
        let thread = LifeThread(api: FakeLife())
        thread.adopt([try JSONDecoder.wire.decode(ThreadWireEntry.self, from: Data(json.utf8))])
        return try #require(thread.entries.first).isVoiceUnverified
    }
    func offers(_ flag: Bool?, _ status: OwnerVoiceStatus?) -> Bool {
        OwnerVoiceRecovery.canRecordMissingVoice(isVoiceUnverified: flag, status: status)
    }
    for line in lines {
        let flagged = try flag(line, #","isVoiceUnverified":true"#)
        #expect(offers(flagged, .init(state: .needed)))
        #expect(!offers(flagged, .init(state: .needed, takesRecordings: false)))
        #expect(!offers(flagged, nil))
        for state in [OwnerVoiceState.ready, .unavailable, .retry, .busy, .unknown] {
            #expect(!offers(flagged, .init(state: state)))
        }
        // An older Life, and any other refusal.
        #expect(!offers(try flag(line, ""), .init(state: .needed)))
        #expect(!offers(try flag(line, #","isVoiceUnverified":false"#), .init(state: .needed)))
    }
}

@Test func recordingHereNeverStandsUnderDirectionsToAnotherDevice() {
    func said(_ status: OwnerVoiceStatus?, wasMissing: Bool = false, flagged: Bool? = true) -> String? {
        OwnerVoiceRecovery.missingVoiceMessage(isVoiceUnverified: flagged, status: status, wasMissing: wasMissing)
    }
    #expect(said(.init(state: .needed)) == OwnerVoiceRecovery.recordMessage)
    #expect(said(.init(state: .ready), wasMissing: true) == OwnerVoiceRecovery.knownMessage)
    // A voice known all along was not recognized: Life's own words stand.
    #expect(said(.init(state: .ready)) == nil)
    #expect(said(.init(state: .needed, takesRecordings: false)) == nil)
    #expect(said(.init(state: .unavailable)) == nil)
    #expect(said(nil) == nil)
    for state in [OwnerVoiceState.needed, .ready] {
        #expect(said(.init(state: state), wasMissing: true, flagged: nil) == nil)
    }
    assertPlainCopy(OwnerVoiceRecovery.recordMessage)
    assertPlainCopy(OwnerVoiceRecovery.knownMessage)
}

@Test func thatWasMeWaitsForAKnownVoice() {
    for state in [OwnerVoiceState.needed, .ready, .unavailable, .retry, .busy, .unknown] {
        #expect(OwnerVoiceRecovery.canLookForClips(.init(state: state)) == (state != .needed))
    }
    #expect(!OwnerVoiceRecovery.canLookForClips(nil))
}
