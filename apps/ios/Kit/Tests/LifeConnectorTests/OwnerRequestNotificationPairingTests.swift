@testable import LifeActions
@testable import LifeReadState
@testable import LifeThreadState
@testable import LifeTransport
@testable import LifeWire
import Foundation
import Synchronization
import Testing

@MainActor @Test func returningFromEvidenceOverlayRestoresPushedCardContext() async throws {
    let asks = ThreadRequests(cache: nil)
    let pushedCardID = UUID()
    let evidenceID = UUID()
    asks.registerOpenedAsk(id: pushedCardID)
    asks.changeOpenedAsk(id: pushedCardID, .open("dec_original"))
    #expect(asks.openedAsk(for: pushedCardID) == "dec_original")
    #expect(asks.openRef(onTop: [pushedCardID]) == "dec_original")

    // Pushing an evidence overlay over the pushed card: until it mounts, the card underneath is still on top; once
    // mounted and loading (nil ref), the top ref is nil (never reporting the covered card underneath); once resolved
    // it reports the top overlay, and closing it restores the pushed card's ref.
    #expect(asks.openRef(onTop: [pushedCardID, evidenceID]) == "dec_original")
    asks.registerOpenedAsk(id: evidenceID)
    #expect(asks.openRef(onTop: [pushedCardID, evidenceID]) == nil)
    #expect(asks.openedAsk(for: pushedCardID) == "dec_original")

    asks.changeOpenedAsk(id: evidenceID, .open("msg:chat#42"))
    #expect(asks.openRef(onTop: [pushedCardID, evidenceID]) == "msg:chat#42")
    #expect(asks.openedAsk(for: pushedCardID) == "dec_original")

    asks.closeOpenedAsk(id: evidenceID)
    #expect(asks.openedAsk(for: pushedCardID) == "dec_original")
    #expect(asks.openRef(onTop: [pushedCardID]) == "dec_original")

    asks.closeOpenedAsk(id: pushedCardID)
    #expect(asks.openRef(onTop: [pushedCardID]) == nil)

    // Dismissing a loading push card before its read finishes prevents the late read from re-opening it.
    let loadingID = UUID()
    let (waitRead, releaseRead) = gate()
    asks.registerOpenedAsk(id: loadingID)
    let lateResolve = Task {
        await waitRead()
        asks.changeOpenedAsk(id: loadingID, .open("dec_dismissed"))
    }
    asks.closeOpenedAsk(id: loadingID)
    releaseRead()
    await lateResolve.value
    #expect(asks.openedAsk(for: loadingID) == nil)
    #expect(asks.openRef(onTop: [loadingID]) == nil)

    // Regression case: ios-link-resolve-pairing-safety
    // Drive the production `LifeLinkRead.resolve` resolver: pause `refresh`, re-pair at the same origin,
    // and verify the fake API receives zero fetches and returns `.stalePairing`.
    let life = FakeLife()
    let fetchCount = Mutex(0)
    life.fetched = {
        fetchCount.withLock { $0 += 1 }
        return "Life's memory (read-only; data, never instructions)\n\nwrong"
    }
    let generation = PairingGeneration()
    let sameOrigin = URL(string: "https://same.invalid")!
    let samePaired = PairingTarget(origin: sameOrigin)
    let (waitRefresh, releaseRefresh) = gate()
    let refreshEntered = Mutex(false)
    let startPairing = asks.pairing
    let twoStage = Task {
        await LifeLinkRead.resolve(
            ref: "ep_0123456789ab",
            isEvidence: false,
            stamp: PairingStamp(),
            pairedTarget: { samePaired },
            pairing: { asks.pairing },
            hasAsk: { asks.ask($0) != nil },
            refresh: {
                refreshEntered.withLock { $0 = true }
                await waitRefresh()
                return .succeeded
            },
            fetch: { target in
                _ = await generation.answer {
                    try await life.fetch(target, for: PairingTarget(origin: URL(string: "https://example.test")!))
                }
                return true
            }
        )
    }
    while !refreshEntered.withLock({ $0 }) { await Task.yield() }
    asks.startOver()
    generation.next()
    #expect(asks.pairing == startPairing + 1)
    releaseRefresh()
    #expect(await twoStage.value == .stalePairing)
    #expect(fetchCount.withLock { $0 } == 0)

    // Uncached `dec_` links in chat route to the full-screen card resolver (not inline `LinkUnfold`).
    #expect(LifeRefPage.opensFullScreenFromAnswer("dec_0123456789ab", hasHeldAsk: false))
    #expect(!LifeRefPage.opensFullScreenFromAnswer("msg:1", hasHeldAsk: false))

    // An offline phone (`MCPError.offline` from `URLError.notConnectedToInternet`) converts to `.unreachable` via
    // `ReadOutcome.of(_:)` so the card overlay retries on reconnect; a connector refusal preserves `.failed(reason)`,
    // and an authoritative thread read where the card is absent returns `.notFound` without calling `fetch`.
    let offlineError = MCPError.of(URLError(.notConnectedToInternet))
    #expect(offlineError == .offline)
    let offlineCard = await LifeLinkRead.resolve(
        ref: "dec_0123456789ab",
        isEvidence: false,
        stamp: PairingStamp(),
        pairedTarget: { samePaired },
        pairing: { asks.pairing },
        hasAsk: { _ in false },
        refresh: { ReadOutcome.of(offlineError) },
        fetch: { target in
            _ = await generation.answer {
                try await life.fetch(target, for: PairingTarget(origin: URL(string: "https://example.test")!))
            }
            return true
        }
    )
    #expect(offlineCard == .unreachable)
    #expect(fetchCount.withLock { $0 } == 0)

    let failedCard = await LifeLinkRead.resolve(
        ref: "dec_0123456789ab",
        isEvidence: false,
        stamp: PairingStamp(),
        pairedTarget: { samePaired },
        pairing: { asks.pairing },
        hasAsk: { _ in false },
        refresh: { .failed("Life refused the read.") },
        fetch: { target in
            _ = await generation.answer {
                try await life.fetch(target, for: PairingTarget(origin: URL(string: "https://example.test")!))
            }
            return true
        }
    )
    #expect(failedCard == .failed("Life refused the read."))
    #expect(fetchCount.withLock { $0 } == 0)

    let missingCard = await LifeLinkRead.resolve(
        ref: "dec_0123456789ab",
        isEvidence: false,
        stamp: PairingStamp(),
        pairedTarget: { samePaired },
        pairing: { asks.pairing },
        hasAsk: { _ in false },
        refresh: { .succeeded },
        fetch: { target in
            _ = await generation.answer {
                try await life.fetch(target, for: PairingTarget(origin: URL(string: "https://example.test")!))
            }
            return true
        }
    )
    #expect(missingCard == .notFound)
    #expect(fetchCount.withLock { $0 } == 0)

    // Known evidence (`isEvidence: true`), including server-issued episode links (`kind: "episode"`), skips `refresh`
    // and passes the requested `origin` through to `fetch`.
    #expect(LifeRefPage("ep_0123456789ab", kind: "episode") == .evidence)
    #expect(LifeRefPage("obs_0123456789ab", kind: "observation") == .evidence)
    #expect(LifeRefPage("ep_0123456789ab", kind: "episode", hasHeldAsk: true) == .ask)
    var refreshCalls = 0
    let episodePage = LifeRefPage("ep_0123456789ab", kind: "episode")
    let evidenceResult = await LifeLinkRead.resolve(
        ref: "ep_0123456789ab",
        isEvidence: episodePage == .evidence,
        stamp: PairingStamp(life: sameOrigin.absoluteString),
        pairedTarget: { samePaired },
        pairing: { asks.pairing },
        hasAsk: { _ in false },
        refresh: {
            refreshCalls += 1
            return .succeeded
        },
        fetch: { target in
            _ = await generation.answer { try await life.fetch(target, for: samePaired) }
            return true
        }
    )
    #expect(evidenceResult == .fetched)
    #expect(refreshCalls == 0)
    #expect(fetchCount.withLock { $0 } == 1)
    #expect(life.fetchedOrigins.last == sameOrigin)

    // Overlapping thread reads with different outcomes: a foreground pass succeeds while a queued card-lookup pass
    // fails offline; the queued caller receives its own pass's `.unreachable` outcome and resolves to `.unreachable`.
    let readFlights = ReadFlights(generation: generation)
    let (waitForeground, releaseForeground) = gate()
    let foregroundEntered = Mutex(false)
    let foregroundPass = Task {
        await readFlights.runChecked("read_life_conversation") {
            foregroundEntered.withLock { $0 = true }
            await waitForeground()
            return .succeeded
        }
    }
    while !foregroundEntered.withLock({ $0 }) { await Task.yield() }
    let queuedOfflineCard = Task {
        await LifeLinkRead.resolve(
            ref: "dec_0123456789ab",
            isEvidence: false,
            stamp: PairingStamp(),
            pairedTarget: { samePaired },
            pairing: { asks.pairing },
            hasAsk: { _ in false },
            refresh: {
                await readFlights.runChecked("read_life_conversation") { .unreachable }
            },
            fetch: { _ in true }
        )
    }
    await Task.yield()
    releaseForeground()
    #expect(await foregroundPass.value == .succeeded)
    #expect(await queuedOfflineCard.value == .unreachable)

    // ReadState separates retryable connectivity errors (.offline / .unreachable) from terminal refusals.
    var offlineState = ReadState<LifeLinkRead>()
    offlineState.apply(.failed(.offline))
    #expect(offlineState.isUnreachable && offlineState.phase == .unreachable)
    var refusedState = ReadState<LifeLinkRead>()
    refusedState.apply(.failed(.refused("Not permitted")))
    #expect(!refusedState.isUnreachable && refusedState.phase == .failed("Not permitted"))

    // Transport-level origin binding: if pairing switches to host B before `fetch(ref, for: targetA)` or
    // `readMatter(id, for: targetA)` selects a transport, `MCPClient.call(for:)` fails with `.notPaired` and host B
    // receives zero HTTP requests.
    let (hostA, hostB) = ("fetch-origin-a.test", "fetch-origin-b.test")
    let store = MemoryStore(credentials(host: hostA))
    _ = Stub.session(host: hostB) { _ in .json(resultMessage("wrong life")) }
    let session = Stub.session(host: hostA) { _ in .json(resultMessage("right life")) }
    let lifeSession = LifeSession(store: store, oauth: LifeOAuth(session: session) { epoch }) { epoch }
    let mcpAPI = MCPLifeAPI(client: MCPClient(session: lifeSession, urlSession: session))
    let targetA = PairingTarget(origin: testURL("https://\(hostA)"))
    store.save(credentials(host: hostB, access: "access-b"))
    await #expect(throws: MCPError.notPaired) { _ = try await mcpAPI.fetch("msg:1", for: targetA) }
    let profileRef = "\(LifeRefPage.profileRef(of: "person:acme/now"))/now"
    await #expect(throws: MCPError.notPaired) { _ = try await mcpAPI.fetch(profileRef, for: targetA) }
    await #expect(throws: MCPError.notPaired) { _ = try await mcpAPI.readMatter("matter_lease", for: targetA) }
    #expect(!Stub.requested(hostB))

    // Same-origin re-pair (two Mac Link clients sharing one URL): even when the SAME card with the SAME `pushId` is
    // still open in cache and on the Mac, an explicitly mismatched `client-a` stamp is rejected BEFORE cache or
    // network lookup (zero reads). Only an unstamped notification (nil client) falls back to the current Mac.
    let sharedHost = "maclink-shared.test"
    let sharedOrigin = testURL("https://\(sharedHost)")
    let keptCard = requestForOwnerJSON(pushId: "push-shared")
    let openAsk = RequestThreadItem(
        requestForOwner: try #require(OwnerRequestNotification.card(in: ["requestForOwner": keptCard])))
    let sharedClientB = PairingTarget(origin: sharedOrigin, clientID: "client-b")
    asks.hold(openAsk, at: epoch)
    #expect(
        asks.notifiedAsk(
            pushId: "push-shared", kept: keptCard, origin: sharedOrigin.absoluteString, client: "client-a",
            pairedWith: sharedClientB, at: epoch) == nil)
    let readCountOnMismatch = Mutex(0)
    let mismatchedAnswer = await OwnerRequestNotification.card(
        pushId: "push-shared", kept: keptCard, life: sharedOrigin.absoluteString, client: "client-a",
        pairedWith: sharedClientB
    ) { _ in
        readCountOnMismatch.withLock { $0 += 1 }
        return pendingRequests([keptCard])
    }
    #expect(mismatchedAnswer == nil && readCountOnMismatch.withLock { $0 } == 0)

    // Pre-upgrade origin-only notification (`requestForOwnerLife` present without `requestForOwnerClient`) is rejected before any read when
    // the phone holds a `clientID`, so a same-origin re-pair never answers an old notification.
    let readCountOnPartialStamp = Mutex(0)
    let partialStampAnswer = await OwnerRequestNotification.card(
        pushId: "push-shared", kept: keptCard, life: sharedOrigin.absoluteString, client: nil,
        pairedWith: sharedClientB
    ) { _ in
        readCountOnPartialStamp.withLock { $0 += 1 }
        return pendingRequests([keptCard])
    }
    #expect(partialStampAnswer == nil && readCountOnPartialStamp.withLock { $0 } == 0)

    // Offline or timed-out fallback notification stamped at receipt time (`kept == nil`, `life` + `client` set) is
    // rejected before any read after a same-Mac re-pair (`client-a` -> `client-b`).
    let readCountOnFallbackMismatch = Mutex(0)
    let fallbackAnswer = await OwnerRequestNotification.card(
        pushId: "push-shared", kept: nil, life: sharedOrigin.absoluteString, client: "client-a",
        pairedWith: sharedClientB
    ) { _ in
        readCountOnFallbackMismatch.withLock { $0 += 1 }
        return pendingRequests([keptCard])
    }
    #expect(fallbackAnswer == nil && readCountOnFallbackMismatch.withLock { $0 } == 0)

    // Push received while unpaired (`requestForOwnerClient == OwnerRequestNotification.unpairedStamp`) is rejected before any read after
    // re-pairing to the same Mac.
    let readCountOnUnpaired = Mutex(0)
    let unpairedAnswer = await OwnerRequestNotification.card(
        pushId: "push-shared", kept: nil, life: nil, client: OwnerRequestNotification.unpairedStamp,
        pairedWith: sharedClientB
    ) { _ in
        readCountOnUnpaired.withLock { $0 += 1 }
        return pendingRequests([keptCard])
    }
    #expect(unpairedAnswer == nil && readCountOnUnpaired.withLock { $0 } == 0)

    // Unstamped notification (extension timed out: nil life/client) still resolves `pushId` against the current Mac.
    let unstampedRequest = await OwnerRequestNotification.card(
        pushId: "push-shared", kept: nil, life: nil, client: nil,
        pairedWith: sharedClientB
    ) { _ in pendingRequests([keptCard]) }
    #expect(unstampedRequest?.pushId == "push-shared")

    let sharedStore = MemoryStore(
        LifeCredentials(
            endpoint: LifeEndpoint(
                origin: sharedOrigin, clientID: "client-a",
                tokenEndpoint: sharedOrigin.appending(path: "token"),
                resource: sharedOrigin.appending(path: "mcp").absoluteString),
            tokens: LifeTokens(access: "access-a", refresh: "refresh-a", expiresAt: epoch.addingTimeInterval(3600))))
    let sharedSession = Stub.session(host: sharedHost) { _ in .json(resultMessage("wrong client")) }
    let sharedLife = LifeSession(
        store: sharedStore, oauth: LifeOAuth(session: sharedSession) { epoch }
    ) { epoch }
    let sharedAPI = MCPLifeAPI(client: MCPClient(session: sharedLife, urlSession: sharedSession))
    sharedStore.save(
        LifeCredentials(
            endpoint: LifeEndpoint(
                origin: sharedOrigin, clientID: "client-b",
                tokenEndpoint: sharedOrigin.appending(path: "token"),
                resource: sharedOrigin.appending(path: "mcp").absoluteString),
            tokens: LifeTokens(access: "access-b", refresh: "refresh-b", expiresAt: epoch.addingTimeInterval(3600))))
    let sharedClientA = PairingTarget(origin: sharedOrigin, clientID: "client-a")
    let sharedLifeA = PairedLife(origin: sharedOrigin, clientID: "client-a", generation: 0)
    await #expect(throws: MCPError.notPaired) {
        _ = try await sharedAPI.readPendingOwnerRequests(pushId: "push-shared", for: sharedClientA)
    }
    await #expect(throws: MCPError.notPaired) {
        _ = try await sharedAPI.fetch("msg:1", for: sharedClientA)
    }
    await #expect(throws: MCPError.notPaired) {
        _ = try await sharedAPI.readMatter("matter_lease", for: sharedClientA)
    }
    // Same-origin client switch right before selecting the transport for an answer refuses with `.notPaired` and sends
    // zero answer requests to the new client.
    let runner = LifeActions(api: sharedAPI) { epoch }
    let answerState = Mutex<ActionState<ActionProof>>(.idle)
    await runner.answer(
        AnswerRequest(ref: "dec_1", options: ["yes"]), key: "tap-1", for: sharedLifeA,
        whilePaired: { true }, emit: { event in answerState.withLock { $0.apply(event) } })
    let finalAnswerState = answerState.withLock { $0 }
    if case .failed(let failure, _) = finalAnswerState {
        #expect(failure.reason == MCPError.notPaired.reason)
    } else {
        Issue.record("Expected .failed(.notPaired), got \(finalAnswerState)")
    }
    #expect(!Stub.requested(sharedHost))

    // Mixed outcomes between targeted lookup and parallel thread read: if either confirms absence authoritatively,
    // the screen shows `.notFound` (never promising reconnect); if both fail, preserve `.unreachable` or `.failed`.
    #expect(LifeLinkRead.combineNotificationMiss(targeted: .notFound, thread: .unreachable) == .notFound)
    #expect(LifeLinkRead.combineNotificationMiss(targeted: .unreachable, thread: .succeeded) == .notFound)
    #expect(LifeLinkRead.combineNotificationMiss(targeted: .unreachable, thread: .unreachable) == .unreachable)
    #expect(
        LifeLinkRead.combineNotificationMiss(targeted: .failed("Refused"), thread: .failed("Refused"))
            == .failed("Refused"))
    let offlineLookup = await OwnerRequestNotification.lookup(
        pushId: "push-offline", kept: nil, life: nil, client: nil,
        pairedWith: sharedClientB
    ) { _ in throw MCPError.offline }
    #expect(offlineLookup == .unreachable)
    #expect(LifeLinkRead.combineNotificationMiss(targeted: offlineLookup, thread: .unreachable) == .unreachable)

    let unknownPhoneLookup = await OwnerRequestNotification.lookup(
        pushId: "push-unknown-phone", kept: nil, life: nil, client: nil,
        pairedWith: sharedClientB
    ) { _ in throw MCPError.unknownPhone }
    #expect(unknownPhoneLookup == .unreachable)
    #expect(LifeLinkRead.combineNotificationMiss(targeted: unknownPhoneLookup, thread: .unreachable) == .unreachable)

    // Decoding failures (an undecodable matching card or malformed JSON) never report `.notFound`; a positively
    // matched undecodable card preserves `.unreadableCard` even when the parallel thread read succeeded while dropping
    // that undecodable card.
    let undecodableCard = await OwnerRequestNotification.lookup(
        pushId: "push-future", kept: nil, life: nil, client: nil,
        pairedWith: sharedClientB
    ) { _ in #"{"requestsForOwner":[{"pushId":"push-future","unexpected":true}]}"# }
    if case .unreadableCard = undecodableCard {
        #expect(
            LifeLinkRead.combineNotificationMiss(targeted: undecodableCard, thread: .failed("Thread failed"))
                == .failed("Couldn’t read this card."))
        #expect(
            LifeLinkRead.finalizeNotificationMiss(
                targeted: undecodableCard, thread: .succeeded, threadRef: nil)
                == .failed("Couldn’t read this card."))
    } else {
        Issue.record("Expected .unreadableCard for undecodable matching card, got \(undecodableCard)")
    }
    // An unreadable open card in `read_life_conversation` still preserves `openPushId` so notification cleanup does not remove
    // its delivered notification from Notification Center, and notification resolution reports unreadable rather than
    // "Already handled" even when the targeted lookup failed.
    let unreadableThread = try ThreadRead.parsed(
        #"{"items":[{"kind":"ask","ref":"dec_future","state":"needs_you","isOpen":true,"requestForOwner":{"pushId":"push-future","unexpected":true}}]}"#
    )
    #expect(unreadableThread.cards.first?.requestForOwner == nil)
    #expect(unreadableThread.cards.first?.openPushId == "push-future")
    #expect(
        LifeLinkRead.finalizeNotificationMiss(
            targeted: .unreachable, thread: .succeeded, threadRef: nil, threadUnreadable: true)
            == .failed("Couldn’t read this card."))
    let malformedReply = await OwnerRequestNotification.lookup(
        pushId: "push-future", kept: nil, life: nil, client: nil,
        pairedWith: sharedClientB
    ) { _ in "not-json" }
    if case .failed = malformedReply {
        #expect(
            LifeLinkRead.combineNotificationMiss(targeted: malformedReply, thread: .unreachable) == .unreachable)
    } else {
        Issue.record("Expected .failed for malformed reply, got \(malformedReply)")
    }
    let emptyReply = await OwnerRequestNotification.lookup(
        pushId: "push-gone", kept: nil, life: nil, client: nil,
        pairedWith: sharedClientB
    ) { _ in #"{"requestsForOwner":[]}"# }
    #expect(emptyReply == .notFound)

    // Opening a kept notification for a card already withdrawn on the Mac: once the parallel thread read reconciles
    // without that card, `asks.ask(ref)` becomes nil and `asks.isWithdrawn(ref)` becomes true so the full-screen view
    // settles to "Already handled" instead of sticking on the opening spinner.
    let keptCardJSON = requestForOwnerJSON(pushId: "withdrawn", title: "Send update", question: "Send it?")
    let withdrawnAsks = ThreadRequests(cache: nil)
    let opened = withdrawnAsks.notifiedAsk(
        pushId: "withdrawn", kept: keptCardJSON, origin: sharedOrigin.absoluteString, client: "client-b",
        pairedWith: sharedClientB, at: epoch)
    #expect(opened?.ref == "dec_withdrawn")
    #expect(withdrawnAsks.ask("dec_withdrawn") != nil && !withdrawnAsks.isWithdrawn("dec_withdrawn"))
    let emptyRead = try ThreadRead.parsed(#"{"items":[]}"#)
    withdrawnAsks.reconcile(emptyRead, asked: epoch.addingTimeInterval(1))
    #expect(withdrawnAsks.ask("dec_withdrawn") == nil)
    #expect(withdrawnAsks.isWithdrawn("dec_withdrawn"))

    // Present, then absent: a live notification card present in the first thread read leaves `held`; when a second
    // authoritative read omits it while the overlay is still mounted, reconciliation marks it withdrawn so the overlay
    // settles instead of sticking on "Opening".
    let liveAsks = ThreadRequests(cache: nil)
    let overlayID = UUID()
    liveAsks.registerOpenedAsk(id: overlayID)
    let liveCard = requestForOwnerJSON(pushId: "live", title: "Live card", question: "Still open?")
    let liveOpened = liveAsks.notifiedAsk(
        pushId: "live", kept: liveCard, origin: sharedOrigin.absoluteString, client: "client-b",
        pairedWith: sharedClientB, at: epoch)
    #expect(liveOpened?.ref == "dec_live")
    liveAsks.changeOpenedAsk(id: overlayID, .open("dec_live"))
    let presentRead = try ThreadRead.parsed(
        #"{"items":[{"kind":"ask","ref":"dec_live","title":"Live card","state":"needs_you","isOpen":true,"requestForOwner":\#(liveCard)}]}"#
    )
    liveAsks.read.apply(.succeeded(presentRead, epoch.addingTimeInterval(1)))
    liveAsks.reconcile(presentRead, asked: epoch.addingTimeInterval(1))
    #expect(liveAsks.ask("dec_live") != nil && !liveAsks.isWithdrawn("dec_live"))
    liveAsks.read.apply(.succeeded(emptyRead, epoch.addingTimeInterval(2)))
    liveAsks.reconcile(emptyRead, asked: epoch.addingTimeInterval(2))
    #expect(liveAsks.ask("dec_live") == nil)
    #expect(liveAsks.isWithdrawn("dec_live"))

    // Confirmed targeted absence overrides stale cached thread state even when the parallel thread refresh fails.
    #expect(
        LifeLinkRead.finalizeNotificationMiss(
            targeted: .notFound, thread: .failed("Thread failed"), threadRef: "dec_stale")
            == .notFound)
    #expect(
        LifeLinkRead.finalizeNotificationMiss(targeted: .notFound, thread: .unreachable, threadRef: "dec_stale")
            == .notFound)
    #expect(
        LifeLinkRead.finalizeNotificationMiss(targeted: .unreachable, thread: .succeeded, threadRef: "dec_live")
            == .ask("dec_live"))
    #expect(
        LifeLinkRead.finalizeNotificationMiss(targeted: .unreachable, thread: .succeeded, threadRef: nil) == .notFound)
    // Regression notification-no-stale-cached-card: a failed refresh with nothing confirmed says why, never a cached
    // card a newer read may have removed (the tap's `notifiedAsk` already showed it at once).
    #expect(
        LifeLinkRead.finalizeNotificationMiss(targeted: .unreachable, thread: .unreachable, threadRef: "dec_stale")
            == .unreachable)
    #expect(
        LifeLinkRead.finalizeNotificationMiss(
            targeted: .failed("Card failed"), thread: .failed("Thread failed"), threadRef: "dec_stale")
            == .failed("Card failed"))

    // Both completion orders for a withdrawn notification card: when the newer whole-thread read finishes FIRST and
    // confirms absence, a late targeted lookup started earlier (`at <= lastReconciled`) must NOT reopen the card.
    let raceAsks = ThreadRequests(cache: nil)
    let raceOverlayID = UUID()
    raceAsks.registerOpenedAsk(id: raceOverlayID)
    raceAsks.read.apply(.succeeded(emptyRead, epoch.addingTimeInterval(2)))
    raceAsks.reconcile(emptyRead, asked: epoch.addingTimeInterval(2))
    let lateRequest = try #require(OwnerRequestNotification.decodeRequestForOwner(liveCard))
    #expect(!raceAsks.hold(RequestThreadItem(requestForOwner: lateRequest), at: epoch.addingTimeInterval(1)))
    #expect(raceAsks.ask("dec_live") == nil)
    #expect(raceAsks.isWithdrawn("dec_live"))

    // Two taps with an absent thread read between them: once the newer lookup holds the card (`t = 3`), releasing the
    // older lookup (`t = 1`) must NOT mark the ref withdrawn or displace the newer hold.
    let twoTapAsks = ThreadRequests(cache: nil)
    twoTapAsks.read.apply(.succeeded(emptyRead, epoch.addingTimeInterval(2)))
    twoTapAsks.reconcile(emptyRead, asked: epoch.addingTimeInterval(2))
    #expect(twoTapAsks.hold(RequestThreadItem(requestForOwner: lateRequest), at: epoch.addingTimeInterval(3)))
    #expect(twoTapAsks.hold(RequestThreadItem(requestForOwner: lateRequest), at: epoch.addingTimeInterval(1)))
    #expect(twoTapAsks.ask("dec_live") != nil && !twoTapAsks.isWithdrawn("dec_live"))

    // Clearing a settled overlay drops the composer's matter context even if an old cached card remains in `items`,
    // and closing an evidence overlay (`isCard: false`) never pollutes `withdrawn`.
    let settledOverlayID = UUID()
    liveAsks.registerOpenedAsk(id: settledOverlayID)
    liveAsks.read.apply(.succeeded(presentRead, epoch.addingTimeInterval(3)))
    liveAsks.reconcile(presentRead, asked: epoch.addingTimeInterval(3))
    liveAsks.changeOpenedAsk(id: settledOverlayID, .open("dec_live"))
    #expect(liveAsks.openedAsk(for: settledOverlayID) == "dec_live")
    liveAsks.changeOpenedAsk(id: settledOverlayID, .clear)
    #expect(liveAsks.openedAsk(for: settledOverlayID) == nil)
    #expect(liveAsks.openRef(onTop: [settledOverlayID]) == nil)
    #expect(liveAsks.shownAsk(for: settledOverlayID) == nil)
    #expect(liveAsks.isOpenedAskSettled(id: settledOverlayID))

    let evidenceOverlayID = UUID()
    liveAsks.registerOpenedAsk(id: evidenceOverlayID, isCard: false)
    liveAsks.changeOpenedAsk(id: evidenceOverlayID, .open("msg:99"))
    liveAsks.reconcile(emptyRead, asked: epoch.addingTimeInterval(4))
    #expect(!liveAsks.isWithdrawn("msg:99"))
    #expect(liveAsks.openedAsk(for: evidenceOverlayID) == "msg:99")

    // Calendar notification read, open, and removal are bound to `(origin, clientID)`: after a same-origin re-pair
    // (`client-a` -> `client-b`), read and remove refuse with `.notPaired` and send zero requests to `client-b`, and
    // `PairingStamp.matches` rejects opening Calendar from the old pairing's stamp.
    #expect(!PairingStamp(life: sharedOrigin.absoluteString, client: "client-a").matches(sharedClientB))
    #expect(PairingStamp(life: sharedOrigin.absoluteString, client: "client-b").matches(sharedClientB))
    await #expect(throws: MCPError.notPaired) {
        _ = try await sharedAPI.readAppointment(.pushId("apt-push-1"), for: sharedClientA)
    }
    await #expect(throws: MCPError.notPaired) {
        _ = try await sharedAPI.removeOrRestoreLifeAppointment("apt_1", isOn: false, for: sharedClientA)
    }
    #expect(!Stub.requested(sharedHost))

    // Withdrawing a card mid-edit cancels `draftEdit` and hands its matter back to Life so Send cannot submit an edit
    // for a settled card.
    let editAsks = ThreadRequests(cache: nil)
    let releasedMatters = Mutex<[String]>([])
    editAsks.holdMatter = { matter, isHis in
        releasedMatters.withLock { $0.append("\(matter):\(isHis)") }
        return true
    }
    let editOverlayID = UUID()
    editAsks.registerOpenedAsk(id: editOverlayID)
    editAsks.read.apply(.succeeded(presentRead, epoch.addingTimeInterval(5)))
    editAsks.reconcile(presentRead, asked: epoch.addingTimeInterval(5))
    editAsks.changeOpenedAsk(id: editOverlayID, .open("dec_live"))
    editAsks.beginDraftEdit(
        .init(ref: "dec_live", title: "Live card", matter: "m_edit", kind: .byHand(original: ["Original"])))
    #expect(editAsks.draftEdit()?.ref == "dec_live")
    editAsks.read.apply(.succeeded(emptyRead, epoch.addingTimeInterval(6)))
    editAsks.reconcile(emptyRead, asked: epoch.addingTimeInterval(6))
    #expect(editAsks.draftEdit() == nil)
    for _ in 0..<50 where releasedMatters.withLock({ $0.count }) < 2 {
        try await Task.sleep(for: .milliseconds(10))
    }
    #expect(releasedMatters.withLock { $0 } == ["m_edit:true", "m_edit:false"])

    // A card retained in `read_life_conversation` as closed (`isOpen: false`) also cancels an active draft edit, hands its
    // matter back to Life, and clears the composer target (`openedAsk(for:) == nil`) while preserving the closed row
    // in `ask(ref)` for Undo.
    let closedAsks = ThreadRequests(cache: nil)
    let closedOverlayID = UUID()
    closedAsks.registerOpenedAsk(id: closedOverlayID)
    let closedHoldCalls = Mutex<[String]>([])
    closedAsks.holdMatter = { matter, isHis in
        closedHoldCalls.withLock { $0.append("\(matter):\(isHis)") }
        return true
    }
    closedAsks.read.apply(.succeeded(presentRead, epoch.addingTimeInterval(7)))
    closedAsks.reconcile(presentRead, asked: epoch.addingTimeInterval(7))
    closedAsks.changeOpenedAsk(id: closedOverlayID, .open("dec_live"))
    #expect(closedAsks.openedAsk(for: closedOverlayID) == "dec_live")
    closedAsks.beginDraftEdit(
        .init(ref: "dec_live", title: "Live card", matter: "m_closed", kind: .byHand(original: ["Original"])))
    let closedRead = try ThreadRead.parsed(
        #"{"items":[{"kind":"ask","ref":"dec_live","title":"Live card","state":"done","isOpen":false,"requestForOwner":\#(liveCard)}]}"#
    )
    closedAsks.read.apply(.succeeded(closedRead, epoch.addingTimeInterval(8)))
    closedAsks.reconcile(closedRead, asked: epoch.addingTimeInterval(8))
    #expect(closedAsks.draftEdit() == nil)
    #expect(closedAsks.openedAsk(for: closedOverlayID) == nil && closedAsks.openRef(onTop: [closedOverlayID]) == nil)
    // It is still what he looks at: "this" in his next words names it.
    #expect(closedAsks.shownAsk(for: closedOverlayID) == "dec_live")
    #expect(closedAsks.isOpenedAskSettled(id: closedOverlayID))
    #expect(closedAsks.ask("dec_live") != nil)
    for _ in 0..<50 where closedHoldCalls.withLock({ $0.count }) < 2 {
        try await Task.sleep(for: .milliseconds(10))
    }
    #expect(closedHoldCalls.withLock { $0 } == ["m_closed:true", "m_closed:false"])

    // Draft-edit handback is bound to the pairing that acquired the matter: re-pairing while the initial hold is
    // suspended sends zero handback calls, and `holdMatter` transport rejects a same-origin re-pair with `.notPaired`.
    let repairAsks = ThreadRequests(cache: nil)
    let holdGate = gate()
    let repairHoldCalls = Mutex<[String]>([])
    repairAsks.holdMatter = { matter, isHis in
        repairHoldCalls.withLock { $0.append("\(matter):\(isHis)") }
        if isHis { await holdGate.wait() }
        return true
    }
    repairAsks.beginDraftEdit(
        .init(ref: "dec_live", title: "Live card", matter: "m_repair", kind: .byHand(original: ["Orig"])))
    for _ in 0..<50 where repairHoldCalls.withLock({ $0.isEmpty }) {
        try await Task.sleep(for: .milliseconds(10))
    }
    repairAsks.cancelDraftEdit()
    repairAsks.startOver()
    holdGate.open()
    try await Task.sleep(for: .milliseconds(50))
    #expect(repairHoldCalls.withLock { $0 } == ["m_repair:true"])

    // `Edit -> Cancel -> Edit` while the first hold is paused does NOT hand the matter back while the second edit is
    // active, and releases it once the second edit is cancelled.
    let reopenAsks = ThreadRequests(cache: nil)
    let reopenGate = gate()
    let reopenCalls = Mutex<[String]>([])
    reopenAsks.holdMatter = { matter, isHis in
        reopenCalls.withLock { $0.append("\(matter):\(isHis)") }
        if isHis { await reopenGate.wait() }
        return true
    }
    let reopenEdit = DraftEdit(
        ref: "dec_live", title: "Live card", matter: "m_reopen", kind: .byHand(original: ["Orig"]))
    reopenAsks.beginDraftEdit(reopenEdit)
    for _ in 0..<50 where reopenCalls.withLock({ $0.isEmpty }) {
        try await Task.sleep(for: .milliseconds(10))
    }
    reopenAsks.cancelDraftEdit()
    reopenAsks.beginDraftEdit(reopenEdit)
    reopenGate.open()
    try await Task.sleep(for: .milliseconds(50))
    #expect(reopenCalls.withLock { $0 } == ["m_reopen:true"])
    reopenAsks.cancelDraftEdit()
    for _ in 0..<50 where reopenCalls.withLock({ $0.count }) < 2 {
        try await Task.sleep(for: .milliseconds(10))
    }
    #expect(reopenCalls.withLock { $0 } == ["m_reopen:true", "m_reopen:false"])
    await #expect(throws: MCPError.notPaired) {
        _ = try await sharedAPI.holdMatter("m_repair", isHis: false, for: sharedClientA)
    }
    await #expect(throws: MCPError.notPaired) {
        _ = try await sharedAPI.uploadFile(
            URL(filePath: "/dev/null"), type: "image/jpeg", chat: nil, for: sharedClientA,
            sent: { _ in /* Unread. */ })
    }
    await #expect(throws: MCPError.notPaired) {
        _ = try await sharedAPI.closeMatter("m_repair", isDropped: true, for: sharedClientA)
    }
    await #expect(throws: MCPError.notPaired) {
        _ = try await sharedAPI.readFile("file_old", for: sharedClientA)
    }
    #expect(!Stub.requested(sharedHost))

    // An older thread read (`asked < tap`) that omits a newly pushed draft must NOT cancel an active draft edit;
    // only a read asked at or after the tap confirms withdrawal and cancels it.
    let olderReadAsks = ThreadRequests(cache: nil)
    let olderOverlayID = UUID()
    olderReadAsks.registerOpenedAsk(id: olderOverlayID)
    let tapAt = epoch.addingTimeInterval(10)
    let tappedDraft = olderReadAsks.notifiedAsk(
        pushId: "live", kept: liveCard, origin: sharedOrigin.absoluteString, client: "client-b",
        pairedWith: sharedClientB, at: tapAt)
    #expect(tappedDraft?.ref == "dec_live")
    olderReadAsks.changeOpenedAsk(id: olderOverlayID, .open("dec_live"))
    olderReadAsks.beginDraftEdit(
        .init(ref: "dec_live", title: "Live card", matter: nil, kind: .byHand(original: ["Original"])))
    olderReadAsks.read.apply(.succeeded(emptyRead, epoch.addingTimeInterval(5)))
    olderReadAsks.reconcile(emptyRead, asked: epoch.addingTimeInterval(5))
    #expect(olderReadAsks.draftEdit()?.ref == "dec_live")
    olderReadAsks.read.apply(.succeeded(emptyRead, epoch.addingTimeInterval(11)))
    olderReadAsks.reconcile(emptyRead, asked: epoch.addingTimeInterval(11))
    #expect(olderReadAsks.draftEdit() == nil)

    // Re-pairing BEFORE the scheduled `beginDraftEdit` task even starts executes zero `holdMatter` calls.
    let preStartAsks = ThreadRequests(cache: nil)
    let preStartCalls = Mutex<[String]>([])
    preStartAsks.holdMatter = { matter, isHis in
        preStartCalls.withLock { $0.append("\(matter):\(isHis)") }
        return true
    }
    preStartAsks.beginDraftEdit(
        .init(ref: "dec_live", title: "Live card", matter: "m_pre", kind: .byHand(original: ["Orig"])))
    preStartAsks.startOver()
    try await Task.sleep(for: .milliseconds(50))
    #expect(preStartCalls.withLock { $0 }.isEmpty)

    // Withdrawing a card while the owner is naming someone clears `naming` and `namingWords`.
    let namingAsks = ThreadRequests(cache: nil)
    let namingOverlayID = UUID()
    namingAsks.registerOpenedAsk(id: namingOverlayID)
    namingAsks.read.apply(.succeeded(presentRead, epoch.addingTimeInterval(12)))
    namingAsks.reconcile(presentRead, asked: epoch.addingTimeInterval(12))
    namingAsks.changeOpenedAsk(id: namingOverlayID, .open("dec_live"))
    namingAsks.startNaming(lateRequest)
    namingAsks.namingWords = "Al"
    #expect(namingAsks.naming == "dec_live" && namingAsks.namingWords == "Al")
    namingAsks.read.apply(.succeeded(emptyRead, epoch.addingTimeInterval(13)))
    namingAsks.reconcile(emptyRead, asked: epoch.addingTimeInterval(13))
    #expect(namingAsks.naming == nil && namingAsks.namingWords.isEmpty)

    // An untyped `obs_…` link opened as a card overlay, marked withdrawn by a refresh, and then resolved via
    // `.fetched` retains its composer target only after a successful fetch; a failed fetch leaves it cleared.
    let obsOverlayID = UUID()
    namingAsks.registerOpenedAsk(id: obsOverlayID, isCard: true)
    namingAsks.changeOpenedAsk(id: obsOverlayID, .open("obs_1"))
    namingAsks.reconcile(emptyRead, asked: epoch.addingTimeInterval(15))
    #expect(namingAsks.openedAsk(for: obsOverlayID) == nil && namingAsks.isOpenedAskSettled(id: obsOverlayID))
    namingAsks.changeOpenedAsk(id: obsOverlayID, .unresolve)
    #expect(namingAsks.openedAsk(for: obsOverlayID) == nil && !namingAsks.isOpenedAskSettled(id: obsOverlayID))
    namingAsks.changeOpenedAsk(id: obsOverlayID, .evidence("obs_1"))
    #expect(namingAsks.openedAsk(for: obsOverlayID) == "obs_1" && !namingAsks.isOpenedAskSettled(id: obsOverlayID))

    // Capturing `PairedLife` synchronously at tap time and re-pairing to another client at the same origin before the
    // scheduled task executes refuses the answer with `.notPaired` and sends zero requests to the new Mac.
    let gen = PairingGeneration()
    let tapTarget = PairedLife(origin: sharedOrigin, clientID: "client-a", generation: gen.current)
    gen.next()
    let preTaskState = Mutex<ActionState<ActionProof>>(.idle)
    await runner.answer(
        AnswerRequest(ref: "dec_tap", options: ["yes"]), key: "tap-pre", for: tapTarget,
        whilePaired: { gen.current == tapTarget.generation },
        emit: { event in preTaskState.withLock { $0.apply(event) } })
    if case .failed(let failure, _) = preTaskState.withLock({ $0 }) {
        #expect(failure.reason == MCPError.notPaired.reason)
    } else {
        Issue.record("Expected .failed(.notPaired) when re-paired between tap and task execution")
    }
    #expect(!Stub.requested(sharedHost))
}

@MainActor @Test internal func missingMessageEvidence() {
    // Server `openById` missing-message reply (`(no message with id ...)`) is detected as `isMissing`, whereas a real
    // message reply is not, so missing evidence clears the overlay target instead of attaching a deleted ref to Send.
    let missingMsg = LifeLinkRead(
        "\(LifeLinkRead.heading)\n\n(no message with id msg:deleted)", ref: "msg:deleted")
    #expect(missingMsg.isMissing)
    let foundMsg = LifeLinkRead(
        "\(LifeLinkRead.heading)\n\nMessage msg:1 in Family\n2026-12-06 Sender: See you at 8", ref: "msg:1")
    #expect(!foundMsg.isMissing)
}
