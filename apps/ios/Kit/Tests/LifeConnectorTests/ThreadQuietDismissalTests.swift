@testable import LifeCache
@testable import LifeReadState
@testable import LifeThreadState
@testable import LifeTransport
@testable import LifeWire
import Foundation
import Testing
import Wire

// Plan 2026-12-24-conversation-requests (D4 quiet dismissal + 5s Undo):
// - Quiet dismissal applies to independent `From Life` appearances only; attached turns, grouped rows, links,
//   waitingCount/badge, notifications and owner-request state remain open and untouched.
// - Resurfaces on changed actionable version OR decision evidence (context, said, since, needs even when cardVersion
//   is unchanged), never on clock ticks, time-zone shifts, ordinary refreshes or incidental metadata churn.
// - Pairing-scoped local presentation state keeps zero private prose on disk and performs safe bounded cleanup.

private let dismissBaseNow = Date(timeIntervalSince1970: 1_766_500_000)

private func qJSON(_ value: String) -> String {
    let data = (try? JSONEncoder().encode(value)) ?? Data("\"\"".utf8)
    return String(decoding: data, as: UTF8.self)
}

private func requestItemJSON(
    ref: String,
    cardVersion: String = "v1",
    at: String = "2026-12-24T10:00:00.000Z",
    state: String = "needs_you",
    isOpen: Bool = true,
    waits: Bool = true,
    title: String = "Reply to Dinner group",
    question: String = "Send this reply?",
    context: String? = "Avery asked about dessert for Friday.",
    saidJSON: String? = nil,
    sinceJSON: String? = nil,
    needsJSON: String = "[]",
    pushId: String? = "push_1",
    replaces: String? = nil,
    replacedBy: String? = nil,
    draftText: String? = "I can bring the tart at seven.",
    extraRequestFields: String = ""
) -> String {
    if !isOpen {
        return
            #"{"kind":"ask","ref":\#(qJSON(ref)),"at":\#(qJSON(at)),"state":\#(qJSON(state)),"isOpen":false,"requestForOwner":{"title":\#(qJSON(title))}}"#
    }
    var fields: [String] = [
        #""ref":\#(qJSON(ref))"#,
        #""cardVersion":\#(qJSON(cardVersion))"#,
        #""isWaitingOnOwner":\#(waits)"#,
        #""group":"agent question""#,
        #""title":\#(qJSON(title))"#,
        #""question":\#(qJSON(question))"#,
        #""asker":"agent""#,
        #""options":[{"id":"send","label":"Send","outgoing":true},{"id":"discard","label":"Discard","role":"discard"}]"#,
        #""clips":[]"#,
        #""likelyPeople":[]"#,
        #""links":[]"#,
        #""needs":\#(needsJSON)"#,
    ]
    if let context { fields.append(#""context":\#(qJSON(context))"#) }
    if let saidJSON { fields.append(#""said":\#(saidJSON)"#) }
    if let sinceJSON { fields.append(#""since":\#(sinceJSON)"#) }
    if let pushId { fields.append(#""pushId":\#(qJSON(pushId))"#) }
    if let replaces { fields.append(#""replaces":\#(qJSON(replaces))"#) }
    if let replacedBy { fields.append(#""replacedBy":\#(qJSON(replacedBy))"#) }
    if let draftText {
        fields.append(
            #""draft":{"to":"Dinner group","channel":"whatsapp","bubbles":[\#(qJSON(draftText))]}"#)
    }
    let body = "{" + fields.joined(separator: ",") + extraRequestFields + "}"
    return
        #"{"kind":"ask","ref":\#(qJSON(ref)),"at":\#(qJSON(at)),"state":\#(qJSON(state)),"isOpen":true,"requestForOwner":\#(body)}"#
}

private func parseRead(items: [String], version: String = "r1") throws -> ThreadRead {
    try ThreadRead.parsed(#"{"version":\#(qJSON(version)),"items":[\#(items.joined(separator: ","))]}"#)
}

private func utcCalendar() throws -> Calendar {
    var calendar = Calendar(identifier: .gregorian)
    calendar.timeZone = try #require(TimeZone(identifier: "UTC"))
    return calendar
}

private func tempCache() -> (cache: ReadCache, directory: URL) {
    let dir = FileManager.default.temporaryDirectory.appending(path: "life-dismiss-test-\(UUID().uuidString)")
    return (ReadCache(directory: dir), dir)
}

@MainActor @Test func quietDismissalHidesOnlyIndependentAppearancesAndLeavesWorkOpenWithUndo() throws {
    let calendar = try utcCalendar()
    let cards = ThreadRequests(cache: nil)
    let independentJSON = requestItemJSON(ref: "dec_ind", at: "2026-12-24T10:00:00.000Z")
    let attachedJSON = requestItemJSON(ref: "dec_att", at: "2026-12-24T10:10:00.000Z")
    let read = try parseRead(items: [independentJSON, attachedJSON])
    cards.read.apply(.succeeded(read, dismissBaseNow))

    let independentAsk = try #require(cards.ask("dec_ind"))
    let attachedAsk = try #require(cards.ask("dec_att"))
    let independentAt = try #require(independentAsk.at)
    let attachedAt = try #require(attachedAsk.at)

    var unrelated = ThreadEntry(id: UUID(), at: independentAt - 60, words: "Weather?", key: "", phase: .answered)
    unrelated.answer = "Sunny."
    var explicit = ThreadEntry(id: UUID(), at: attachedAt - 10, words: "Draft for dinner", key: "", phase: .answered)
    explicit.refs = ["dec_att"]
    explicit.answer = "Ready: [Dinner](life:dec_att)."

    let rows = cards.threadRows { _ in false }
    let beforeTimeline = ThreadTimeline(
        entries: [unrelated, explicit], lateReplies: { _ in [] }, calendar: calendar, requests: rows,
        dismissedIndependent: cards.dismissedIndependentRefs(among: rows))
    let originalIndLine = try #require(beforeTimeline.lines.first { $0.id == "ask dec_ind" })
    let originalTurnID = originalIndLine.turnID

    // Quietly dismiss both refs in state; only the independent arrival is suppressed from the timeline.
    let pairing = cards.pairing
    #expect(cards.dismissIndependentAppearance(independentAsk))
    #expect(cards.dismissIndependentAppearance(attachedAsk))

    let dismissed = cards.dismissedIndependentRefs(among: rows)
    let afterTimeline = ThreadTimeline(
        entries: [unrelated, explicit], lateReplies: { _ in [] }, calendar: calendar, requests: rows,
        dismissedIndependent: dismissed)
    #expect(!afterTimeline.lines.contains { $0.id == "ask dec_ind" })
    #expect(afterTimeline.lines.contains { $0.id == "ask dec_att" })

    // Work remains open, queued writes remain empty, badge count unchanged, grouped rows & links still reachable.
    #expect(cards.ask("dec_ind")?.isAnswerable == true)
    #expect(cards.waitingCount(isDiscarded: { _ in false }) == 2)
    #expect(cards.threadRows(isDiscarded: { _ in false }).map(\.ref) == ["dec_ind", "dec_att"])
    #expect(CardRow.resolved([.ask("dec_ind")], latestRef: cards.latestRef(from:)) == [.ask("dec_ind")])
    #expect(cards.queued.entries.isEmpty)

    // Undo restores the independent appearance with the exact same scroll identity (`turnID`).
    #expect(cards.undoDismissIndependentAppearance("dec_ind", pairing: pairing))
    let undoneTimeline = ThreadTimeline(
        entries: [unrelated, explicit], lateReplies: { _ in [] }, calendar: calendar, requests: rows,
        dismissedIndependent: cards.dismissedIndependentRefs(among: rows))
    let restoredLine = try #require(undoneTimeline.lines.first { $0.id == "ask dec_ind" })
    #expect(restoredLine.turnID == originalTurnID)
}

@MainActor @Test func timelineCacheAndScrollIdentityStayStableAcrossDismissAndUndo() throws {
    let calendar = try utcCalendar()
    let cards = ThreadRequests(cache: nil)
    let thread = LifeThread(api: FakeLife(), cache: nil, now: { dismissBaseNow })

    // Independent ask starts on a day before the next turn: dismissing it must not suppress the turn's day header.
    let askJSON = requestItemJSON(ref: "dec_day", at: "2026-12-23T09:00:00.000Z")
    let read = try parseRead(items: [askJSON])
    cards.read.apply(.succeeded(read, dismissBaseNow))
    let ask = try #require(cards.ask("dec_day"))
    let rows = cards.threadRows { _ in false }

    let firstTimeline = thread.timeline(
        calendar: calendar, requests: rows, dismissedIndependent: cards.dismissedIndependentRefs(among: rows))
    #expect(firstTimeline.lines.count == 1)
    let askTurnID = firstTimeline.lines[0].turnID

    #expect(cards.dismissIndependentAppearance(ask))
    let dismissedTimeline = thread.timeline(
        calendar: calendar, requests: rows, dismissedIndependent: cards.dismissedIndependentRefs(among: rows))
    #expect(dismissedTimeline.lines.isEmpty)

    // Scroll fallback: if `firstDrawnTurn` pointed to a dismissed independent request, `firstDrawn` falls back cleanly
    // to the first still-drawn turn without losing position.
    let turnEntry = ThreadEntry(
        id: UUID(), at: Date(timeIntervalSince1970: 1_766_500_100), words: "Hello", key: "", phase: .answered)
    let withTurn = ThreadTimeline(
        entries: [turnEntry], lateReplies: { _ in [] }, calendar: calendar, requests: rows,
        dismissedIndependent: cards.dismissedIndependentRefs(among: rows))
    #expect(withTurn.firstDrawn(from: askTurnID, count: 8, isDrawn: { $0 == turnEntry.id }) == 0)

    // Undo invalidates `LifeThread.timeline` cache and restores the same `turnID`.
    #expect(cards.undoDismissIndependentAppearance("dec_day", pairing: cards.pairing))
    let restored = thread.timeline(
        calendar: calendar, requests: rows, dismissedIndependent: cards.dismissedIndependentRefs(among: rows))
    #expect(restored.lines.count == 1)
    #expect(restored.lines[0].turnID == askTurnID)
}

@MainActor @Test func resurfacesOnContextSaidSinceOrNeedsChangeEvenWithUnchangedCardVersion() throws {
    let cards = ThreadRequests(cache: nil)
    let baseSaid = #"{"at":"2026-12-24T09:50:00Z","by":"Avery","channel":"whatsapp","text":"Who brings dessert?"}"#
    let baseSince = #"{"at":"2026-12-24T09:55:00Z","by":"Robin","channel":"whatsapp","text":"I got drinks."}"#
    let baseNeeds = #"[{"kind":"amount","line":"€45","value":45,"currency":"EUR"}]"#

    let baseItem = requestItemJSON(
        ref: "dec_ev", cardVersion: "v1", context: "Initial context.", saidJSON: baseSaid, sinceJSON: baseSince,
        needsJSON: baseNeeds)
    cards.read.apply(.succeeded(try parseRead(items: [baseItem]), dismissBaseNow))
    let original = try #require(cards.ask("dec_ev"))
    #expect(cards.dismissIndependentAppearance(original))
    #expect(cards.isIndependentAppearanceDismissed(original))

    // 1. Context-only change with identical cardVersion resurfaces.
    let contextChanged = try parseRead(
        items: [
            requestItemJSON(
                ref: "dec_ev", cardVersion: "v1", context: "Receipt arrived: card was charged twice.",
                saidJSON: baseSaid, sinceJSON: baseSince, needsJSON: baseNeeds)
        ])
    #expect(!cards.isIndependentAppearanceDismissed(try #require(contextChanged.ask("dec_ev"))))

    // 2. Said-only change with identical cardVersion resurfaces.
    let saidChanged = try parseRead(
        items: [
            requestItemJSON(
                ref: "dec_ev", cardVersion: "v1", context: "Initial context.",
                saidJSON:
                    #"{"at":"2026-12-24T09:50:00Z","by":"Avery","channel":"whatsapp","text":"We need a high chair too."}"#,
                sinceJSON: baseSince, needsJSON: baseNeeds)
        ])
    #expect(!cards.isIndependentAppearanceDismissed(try #require(saidChanged.ask("dec_ev"))))

    // 3. Since-only change with identical cardVersion resurfaces.
    let sinceChanged = try parseRead(
        items: [
            requestItemJSON(
                ref: "dec_ev", cardVersion: "v1", context: "Initial context.", saidJSON: baseSaid,
                sinceJSON:
                    #"{"at":"2026-12-24T09:58:00Z","by":"Robin","channel":"whatsapp","text":"Venue moved to 8pm."}"#,
                needsJSON: baseNeeds)
        ])
    #expect(!cards.isIndependentAppearanceDismissed(try #require(sinceChanged.ask("dec_ev"))))

    // 4. Needs-only change with identical cardVersion resurfaces (amount and text needs).
    let needsChanged = try parseRead(
        items: [
            requestItemJSON(
                ref: "dec_ev", cardVersion: "v1", context: "Initial context.", saidJSON: baseSaid,
                sinceJSON: baseSince, needsJSON: #"[{"kind":"amount","line":"€60","value":60,"currency":"EUR"}]"#)
        ])
    #expect(!cards.isIndependentAppearanceDismissed(try #require(needsChanged.ask("dec_ev"))))

    let textNeedAdded = try parseRead(
        items: [
            requestItemJSON(
                ref: "dec_ev", cardVersion: "v1", context: "Initial context.", saidJSON: baseSaid,
                sinceJSON: baseSince,
                needsJSON:
                    #"[{"kind":"amount","line":"€45","value":45,"currency":"EUR"},{"kind":"text","line":"Reference INV-9","text":"INV-9","label":"reference"}]"#
            )
        ])
    #expect(!cards.isIndependentAppearanceDismissed(try #require(textNeedAdded.ask("dec_ev"))))

    // 5. Actionable cardVersion change resurfaces.
    let versionChanged = try parseRead(
        items: [
            requestItemJSON(
                ref: "dec_ev", cardVersion: "v2", context: "Initial context.", saidJSON: baseSaid,
                sinceJSON: baseSince, needsJSON: baseNeeds)
        ])
    #expect(!cards.isIndependentAppearanceDismissed(try #require(versionChanged.ask("dec_ev"))))
}

@MainActor @Test func ordinaryRefreshAndIncidentalMetadataChurnDoNotResurface() throws {
    let cards = ThreadRequests(cache: nil)
    let saidA =
        #"{"at":"2026-12-24T09:50:00Z","timeZone":"Europe/Paris","by":"Avery","channel":"whatsapp","text":"Dessert?"}"#
    let sinceA =
        #"{"at":"2026-12-24T09:55:00Z","timeZone":"Europe/Paris","by":"Robin","channel":"whatsapp","text":"7pm works."}"#
    let initial = try parseRead(
        items: [
            requestItemJSON(
                ref: "dec_quiet",
                cardVersion: "v1",
                at: "2026-12-24T10:00:00.000Z",
                context: "Avery asked about dessert.",
                saidJSON: saidA,
                sinceJSON: sinceA,
                pushId: "push_old",
                extraRequestFields:
                    #","icon":"utensils","recommended":"send","edits":["Shorter"],"ridesOn":{"observations":2,"matters":1,"pages":1}"#
            )
        ],
        version: "read-1"
    )
    cards.read.apply(.succeeded(initial, dismissBaseNow))
    #expect(cards.dismissIndependentAppearance(try #require(cards.ask("dec_quiet"))))

    // Ordinary refresh 2 hours later: clock moved, read version changed, pushId changed, timeZone changed,
    // ridesOn counts changed, icon/recommended/edits changed, ask.at reformatted.
    let saidB =
        #"{"at":"2026-12-24T09:50:00Z","timeZone":"Asia/Bangkok","by":"Avery","channel":"whatsapp","text":"Dessert?"}"#
    let sinceB =
        #"{"at":"2026-12-24T09:55:00Z","timeZone":"Asia/Bangkok","by":"Robin","channel":"whatsapp","text":"7pm works."}"#
    let refreshed = try parseRead(
        items: [
            requestItemJSON(
                ref: "dec_quiet",
                cardVersion: "v1",
                at: "2026-12-24T12:00:00.000Z",
                context: "Avery asked about dessert.",
                saidJSON: saidB,
                sinceJSON: sinceB,
                pushId: "push_new",
                extraRequestFields:
                    #","icon":"calendar","recommended":"discard","edits":["Warmer","Brief"],"ridesOn":{"observations":9,"matters":3,"pages":4}"#
            )
        ],
        version: "read-2"
    )
    let later = dismissBaseNow.addingTimeInterval(7200)
    cards.read.apply(.succeeded(refreshed, later))
    cards.reconcile(refreshed, asked: later)

    let refreshedAsk = try #require(cards.ask("dec_quiet"))
    #expect(cards.isIndependentAppearanceDismissed(refreshedAsk))
    #expect(cards.dismissedAppearances.entries.count == 1)
}

@MainActor @Test func editUndoAndReplacementRevisionBehavior() throws {
    let cards = ThreadRequests(cache: nil)
    let v1Read = try parseRead(items: [requestItemJSON(ref: "dec_1", cardVersion: "v1")])
    cards.read.apply(.succeeded(v1Read, dismissBaseNow))
    let ask1 = try #require(cards.ask("dec_1"))

    // Owner starts an inline draft edit in Life's thread composer and types unsaved words.
    cards.beginDraftEdit(
        .init(
            ref: "dec_1", title: "Dinner group", matter: nil,
            kind: .byHand(original: ["I can bring the tart at seven."]), cardVersion: "v1"))
    cards.setDraftEditWords("I can bring the lemon tart at 7:30.")
    #expect(cards.isEditingDraft("dec_1"))

    // Dismissing the independent appearance releases the composer without discarding unsaved words or closing work.
    #expect(cards.dismissIndependentAppearance(ask1))
    #expect(cards.draftEdit() == nil)
    #expect(cards.ask("dec_1")?.isAnswerable == true)

    // Reopening the edit (after Undo or via grouped row) restores the owner's unsaved words.
    #expect(cards.undoDismissIndependentAppearance("dec_1", pairing: cards.pairing))
    cards.beginDraftEdit(
        .init(
            ref: "dec_1", title: "Dinner group", matter: nil,
            kind: .byHand(original: ["I can bring the tart at seven."]), cardVersion: "v1"))
    #expect(cards.draftEditWords() == "I can bring the lemon tart at 7:30.")
    cards.cancelDraftEdit()

    // Dismiss dec_1 again, then a replacement revision dec_2 arrives: dec_2 resurfaces and reconcile prunes dec_1.
    #expect(cards.dismissIndependentAppearance(ask1))
    let replacedRead = try parseRead(
        items: [
            requestItemJSON(ref: "dec_1", cardVersion: "v1", replacedBy: "dec_2"),
            requestItemJSON(ref: "dec_2", cardVersion: "v2", replaces: "dec_1", draftText: "Updated at 7:30."),
        ])
    cards.read.apply(.succeeded(replacedRead, dismissBaseNow.addingTimeInterval(30)))
    cards.reconcile(replacedRead, asked: dismissBaseNow.addingTimeInterval(30))

    let liveRows = cards.threadRows { _ in false }
    #expect(liveRows.map(\.ref) == ["dec_2"])
    #expect(cards.dismissedIndependentRefs(among: liveRows).isEmpty)
    #expect(cards.dismissedAppearances.entries.isEmpty)
}

@MainActor @Test func pairingIsolationNoPrivateProseOnDiskAndBoundedCleanup() throws {
    let (cache, dir) = tempCache()
    defer { try? FileManager.default.removeItem(at: dir) }

    let originA = try #require(URL(string: "http://127.0.0.1:4242"))
    let originB = try #require(URL(string: "http://127.0.0.1:5252"))
    let secretContext = "Private medical appointment note for Dr. Moreau"
    let secretDraft = "Confidential reply body never written to disk"
    let secretRef = "dec_secret_ref_9876"

    let cardsA = ThreadRequests(cache: cache)
    cardsA.setPairingScope(origin: originA, clientID: "client-alpha")
    let read = try parseRead(
        items: [
            requestItemJSON(
                ref: secretRef, cardVersion: "v1", title: "Private title ZZZ", context: secretContext,
                draftText: secretDraft)
        ])
    cardsA.read.apply(.succeeded(read, dismissBaseNow))
    let ask = try #require(cardsA.ask(secretRef))
    #expect(cardsA.dismissIndependentAppearance(ask))

    // Verify raw file on disk contains zero private prose, ref strings, origins, or client IDs.
    let diskFile = dir.appending(path: "dismissed_thread_appearances.json")
    let rawDisk = try String(contentsOf: diskFile, encoding: .utf8)
    for forbidden in [
        secretContext, secretDraft, secretRef, "Private title ZZZ", "Dinner group", "client-alpha", "127.0.0.1",
    ] {
        #expect(!rawDisk.contains(forbidden), "disk leaked \(forbidden)")
    }

    // Same pairing relaunch restores the dismissal.
    let relaunchedA = ThreadRequests(cache: cache)
    relaunchedA.setPairingScope(origin: originA, clientID: "client-alpha")
    #expect(relaunchedA.isIndependentAppearanceDismissed(ask))

    // Different clientID on the same loopback origin stays isolated.
    let loopbackOtherClient = ThreadRequests(cache: cache)
    loopbackOtherClient.setPairingScope(origin: originA, clientID: "client-beta")
    #expect(!loopbackOtherClient.isIndependentAppearanceDismissed(ask))

    // Different origin stays isolated.
    let cardsB = ThreadRequests(cache: cache)
    cardsB.setPairingScope(origin: originB, clientID: "client-alpha")
    #expect(!cardsB.isIndependentAppearanceDismissed(ask))

    // Undo from an earlier pairing after `startOver()` is fenced and does nothing.
    let oldPairing = cardsA.pairing
    cardsA.startOver()
    #expect(cardsA.dismissedAppearances.entries.isEmpty)
    #expect(cardsA.dismissIndependentAppearance(ask))
    #expect(!cardsA.undoDismissIndependentAppearance(secretRef, pairing: oldPairing))
    #expect(cardsA.isIndependentAppearanceDismissed(ask))

    // Bounded capacity cap: dismissing more than `maxEntries` evicts oldest entries cleanly.
    var bounded = DismissedThreadAppearances(
        scope: DismissedThreadAppearances.pairingScope(origin: originA, clientID: "c"))
    for i in 0..<(DismissedThreadAppearances.maxEntries + 15) {
        let item = try #require(
            try parseRead(items: [requestItemJSON(ref: "dec_cap_\(i)", cardVersion: "v1")]).cards.first)
        let didDismiss = bounded.dismiss(item)
        #expect(didDismiss)
    }
    #expect(bounded.entries.count == DismissedThreadAppearances.maxEntries)
    let oldest = try #require(
        try parseRead(items: [requestItemJSON(ref: "dec_cap_0", cardVersion: "v1")]).cards.first)
    let newest = try #require(
        try parseRead(
            items: [requestItemJSON(ref: "dec_cap_\(DismissedThreadAppearances.maxEntries + 14)", cardVersion: "v1")]
        ).cards.first)
    #expect(!bounded.isDismissed(oldest))
    #expect(bounded.isDismissed(newest))

    // Safe reconcile cleanup prunes closed/settled/later asks while keeping still-open unchanged asks.
    let openKeep = try #require(
        try parseRead(items: [requestItemJSON(ref: "dec_keep", cardVersion: "v1")]).cards.first)
    let closedDrop = try #require(
        try parseRead(items: [requestItemJSON(ref: "dec_close", cardVersion: "v1")]).cards.first)
    let laterDrop = try #require(
        try parseRead(items: [requestItemJSON(ref: "dec_later", cardVersion: "v1")]).cards.first)
    let cleanupCards = ThreadRequests(cache: nil)
    #expect(cleanupCards.dismissIndependentAppearance(openKeep))
    #expect(cleanupCards.dismissIndependentAppearance(closedDrop))
    #expect(cleanupCards.dismissIndependentAppearance(laterDrop))
    let nextRead = try parseRead(
        items: [
            requestItemJSON(ref: "dec_keep", cardVersion: "v1"),
            requestItemJSON(ref: "dec_close", cardVersion: "v1", state: "settled", isOpen: false),
            requestItemJSON(ref: "dec_later", cardVersion: "v1", state: "later", isOpen: true),
        ])
    cleanupCards.reconcile(nextRead, asked: dismissBaseNow.addingTimeInterval(60))
    #expect(cleanupCards.isIndependentAppearanceDismissed(openKeep))
    #expect(!cleanupCards.isIndependentAppearanceDismissed(closedDrop))
    #expect(!cleanupCards.isIndependentAppearanceDismissed(laterDrop))
    #expect(cleanupCards.dismissedAppearances.entries.count == 1)
}

@MainActor @Test func resurfacesOnVisualPlaceBankSchemePicturesAndHandoffWithUnchangedCardVersion() throws {
    let cards = ThreadRequests(cache: nil)

    // 1. Visual changes resurface with identical cardVersion.
    let baseVisual = try #require(
        try parseRead(
            items: [
                requestItemJSON(
                    ref: "dec_vis", cardVersion: "v1",
                    extraRequestFields: #","visual":{"html":"<div>A</div>","fallback":"Option A","title":"Compare"}"#)
            ]).ask("dec_vis"))
    #expect(cards.dismissIndependentAppearance(baseVisual))
    let changedVisualHTML = try #require(
        try parseRead(
            items: [
                requestItemJSON(
                    ref: "dec_vis", cardVersion: "v1",
                    extraRequestFields: #","visual":{"html":"<div>B</div>","fallback":"Option A","title":"Compare"}"#)
            ]).ask("dec_vis"))
    #expect(!cards.isIndependentAppearanceDismissed(changedVisualHTML))
    let changedVisualRefs = try #require(
        try parseRead(
            items: [
                requestItemJSON(
                    ref: "dec_vis", cardVersion: "v1",
                    extraRequestFields:
                        #","visual":{"html":"<div>A</div>","fallback":"Option A","title":"Compare","refs":["life:obs_1"]}"#
                )
            ]).ask("dec_vis"))
    #expect(!cards.isIndependentAppearanceDismissed(changedVisualRefs))

    // 2. Place name/address changes resurface even when `line` and `cardVersion` stay identical.
    let basePlace = try #require(
        try parseRead(
            items: [
                requestItemJSON(
                    ref: "dec_place", cardVersion: "v1",
                    needsJSON:
                        #"[{"kind":"place","line":"Dinner spot","name":"Cafe One","address":"10 River Rd","googleMapsUrl":"https://maps.example.test/1"}]"#
                )
            ]).ask("dec_place"))
    #expect(cards.dismissIndependentAppearance(basePlace))
    let changedPlaceAddress = try #require(
        try parseRead(
            items: [
                requestItemJSON(
                    ref: "dec_place", cardVersion: "v1",
                    needsJSON:
                        #"[{"kind":"place","line":"Dinner spot","name":"Cafe One","address":"99 Oak Ave","googleMapsUrl":"https://maps.example.test/1"}]"#
                )
            ]).ask("dec_place"))
    #expect(!cards.isIndependentAppearanceDismissed(changedPlaceAddress))
    let changedPlaceName = try #require(
        try parseRead(
            items: [
                requestItemJSON(
                    ref: "dec_place", cardVersion: "v1",
                    needsJSON:
                        #"[{"kind":"place","line":"Dinner spot","name":"Bistro Two","address":"10 River Rd","googleMapsUrl":"https://maps.example.test/1"}]"#
                )
            ]).ask("dec_place"))
    #expect(!cards.isIndependentAppearanceDismissed(changedPlaceName))

    // 3. Bank/scheme (`bankApp`) and payment verification (`doneSeen`) changes resurface with identical cardVersion.
    let baseBank = try #require(
        try parseRead(
            items: [
                requestItemJSON(
                    ref: "dec_bank", cardVersion: "v1",
                    needsJSON:
                        #"[{"kind":"account","line":"Account 123","number":"123","holder":"Studio","scheme":"th_account"}]"#,
                    extraRequestFields: #","doneSeenBy":"payment""#)
            ]).ask("dec_bank"))
    #expect(cards.dismissIndependentAppearance(baseBank))
    let changedScheme = try #require(
        try parseRead(
            items: [
                requestItemJSON(
                    ref: "dec_bank", cardVersion: "v1",
                    needsJSON:
                        #"[{"kind":"account","line":"Account 123","number":"123","holder":"Studio","scheme":"iban"}]"#,
                    extraRequestFields: #","doneSeenBy":"payment""#)
            ]).ask("dec_bank"))
    #expect(!cards.isIndependentAppearanceDismissed(changedScheme))
    let changedDoneSeen = try #require(
        try parseRead(
            items: [
                requestItemJSON(
                    ref: "dec_bank", cardVersion: "v1",
                    needsJSON:
                        #"[{"kind":"account","line":"Account 123","number":"123","holder":"Studio","scheme":"th_account"}]"#,
                    extraRequestFields:
                        #","doneSeenBy":"payment","doneSeen":{"state":"maybe","line":"Found matching transfer"}"#)
            ]).ask("dec_bank"))
    #expect(!cards.isIndependentAppearanceDismissed(changedDoneSeen))

    // 4. Context pictures (`lifeLinks`) and bound `reviewFiles` changes resurface with identical cardVersion.
    let picA = "file_" + String(repeating: "a", count: 64)
    let picB = "file_" + String(repeating: "b", count: 64)
    let basePics = try #require(
        try parseRead(
            items: [
                requestItemJSON(
                    ref: "dec_pic", cardVersion: "v1",
                    extraRequestFields: #","lifeLinks":[{"ref":"life:file:\#(picA)","kind":"file"}]"#)
            ]).ask("dec_pic"))
    #expect(cards.dismissIndependentAppearance(basePics))
    let changedPics = try #require(
        try parseRead(
            items: [
                requestItemJSON(
                    ref: "dec_pic", cardVersion: "v1",
                    extraRequestFields: #","lifeLinks":[{"ref":"life:file:\#(picB)","kind":"file"}]"#)
            ]).ask("dec_pic"))
    #expect(!cards.isIndependentAppearanceDismissed(changedPics))

    let sha = String(repeating: "c", count: 64)
    let reviewAvail = try #require(
        try parseRead(
            items: [
                requestItemJSON(
                    ref: "dec_rev_file", cardVersion: "v1",
                    extraRequestFields:
                        #","reviewFiles":[{"index":0,"id":"file_\#(sha)","name":"proof.png","mime":"image/png","size":64,"sha256":"\#(sha)","available":true}]"#
                )
            ]).ask("dec_rev_file"))
    #expect(cards.dismissIndependentAppearance(reviewAvail))
    let reviewUnavailable = try #require(
        try parseRead(
            items: [
                requestItemJSON(
                    ref: "dec_rev_file", cardVersion: "v1",
                    extraRequestFields:
                        #","reviewFiles":[{"index":0,"id":"file_\#(sha)","name":"proof.png","mime":"image/png","size":64,"sha256":"\#(sha)","available":false}]"#
                )
            ]).ask("dec_rev_file"))
    #expect(!cards.isIndependentAppearanceDismissed(reviewUnavailable))

    // 5. Desktop handoff changes resurface with identical cardVersion.
    let baseHandoff = try #require(
        try parseRead(
            items: [
                requestItemJSON(
                    ref: "dec_ho", cardVersion: "v1",
                    extraRequestFields:
                        #","desktopSurface":"menu-bar","computerHandoff":{"id":"h1","title":"Check settings","state":"pending","requestedAt":"2026-12-24T10:00:00Z"}"#
                )
            ]).ask("dec_ho"))
    #expect(cards.dismissIndependentAppearance(baseHandoff))
    let shownHandoff = try #require(
        try parseRead(
            items: [
                requestItemJSON(
                    ref: "dec_ho", cardVersion: "v1",
                    extraRequestFields:
                        #","desktopSurface":"menu-bar","computerHandoff":{"id":"h1","title":"Check settings","state":"shown","requestedAt":"2026-12-24T10:00:00Z","acknowledgedAt":"2026-12-24T10:01:00Z","nextStep":"Click Allow"}"#
                )
            ]).ask("dec_ho"))
    #expect(!cards.isIndependentAppearanceDismissed(shownHandoff))
}

@MainActor @Test func dismissBlockedWhileSavingHandBackCommittingAnsweringOrRedrafting() async throws {
    let cards = ThreadRequests(cache: nil)
    let read = try parseRead(items: [requestItemJSON(ref: "dec_busy", cardVersion: "v1")])
    cards.read.apply(.succeeded(read, dismissBaseNow))
    let ask = try #require(cards.ask("dec_busy"))

    // 1. External action running, answeringDrafts, or redrafting blocks dismissal.
    #expect(!cards.canDismissIndependentAppearance(ask, isActionRunning: true))
    #expect(!cards.dismissIndependentAppearance(ask, isActionRunning: true))
    #expect(!cards.canDismissIndependentAppearance(ask, isAnsweringDraft: true))
    #expect(!cards.dismissIndependentAppearance(ask, isAnsweringDraft: true))
    #expect(!cards.canDismissIndependentAppearance(ask, isRedrafting: true))
    #expect(!cards.dismissIndependentAppearance(ask, isRedrafting: true))

    // Wire `wroteSince` or `revision.state == .redoing` blocks default dismissal; explicit stop (`isRedrafting: false`) allows it.
    let wroteSinceAsk = try #require(
        try parseRead(
            items: [
                requestItemJSON(
                    ref: "dec_redraft", cardVersion: "v1",
                    extraRequestFields: #","wroteSince":{"at":"2026-12-24T10:05:00Z"}"#)
            ]).ask("dec_redraft"))
    #expect(!cards.canDismissIndependentAppearance(wroteSinceAsk))
    #expect(!cards.dismissIndependentAppearance(wroteSinceAsk))
    #expect(cards.canDismissIndependentAppearance(wroteSinceAsk, isRedrafting: false))

    // 2. Dismiss during `waitForHandBackAndCommit` is blocked and never aborts the pending commit.
    var releaseHandBack: CheckedContinuation<Bool, Never>?
    var handBackStarted = false
    cards.holdMatter = { _, isHis in
        if !isHis, !handBackStarted {
            handBackStarted = true
            return await withCheckedContinuation { releaseHandBack = $0 }
        }
        return true
    }
    let edit = DraftEdit(
        ref: "dec_busy", title: "Dinner group", matter: "m_busy",
        kind: .byHand(original: ["I can bring the tart at seven."]), cardVersion: "v1")
    cards.beginDraftEdit(edit)
    try await Task.sleep(for: .milliseconds(15))
    cards.cancelDraftEdit()
    for _ in 0..<50 where !handBackStarted { try await Task.sleep(for: .milliseconds(10)) }

    cards.beginDraftEdit(edit)
    cards.setDraftEditWords("I can bring the tart at eight.")
    let submission = try #require(cards.captureDraftEditSubmission())
    let commitTask = Task { @MainActor in
        await cards.waitForHandBackAndCommit(submission)
    }
    for _ in 0..<50 where !cards.isCommittingDraftEdit("dec_busy") {
        try await Task.sleep(for: .milliseconds(5))
    }
    #expect(cards.isCommittingDraftEdit("dec_busy"))
    #expect(!cards.canDismissIndependentAppearance(ask))
    #expect(!cards.dismissIndependentAppearance(ask))
    #expect(cards.draftEdit()?.ref == "dec_busy")

    // Releasing hand-back commits into `savedEdits`; dismiss stays blocked while saving until the new version lands.
    releaseHandBack?.resume(returning: true)
    let request = await commitTask.value
    #expect(request != nil)
    #expect(!cards.isCommittingDraftEdit("dec_busy"))
    #expect(cards.isSavingEdit(of: "dec_busy", cardVersion: "v1"))
    #expect(!cards.canDismissIndependentAppearance(ask))
    #expect(!cards.dismissIndependentAppearance(ask))

    cards.changeSettled("dec_busy", isTaken: true, made: "v2")
    #expect(!cards.canDismissIndependentAppearance(ask))
    let updatedAsk = try #require(
        try parseRead(items: [requestItemJSON(ref: "dec_busy", cardVersion: "v2")]).ask("dec_busy"))
    cards.read.apply(
        .succeeded(try parseRead(items: [requestItemJSON(ref: "dec_busy", cardVersion: "v2")]), dismissBaseNow))
    cards.draftShown("dec_busy", words: ["I can bring the tart at eight."], cardVersion: "v2", isInLifesField: true)
    #expect(cards.canDismissIndependentAppearance(updatedAsk))
    #expect(cards.dismissIndependentAppearance(updatedAsk))
}

@MainActor @Test func onceOnlyCalendarAddsRoutesToDetailAcrossDismissAndUndo() throws {
    let cards = ThreadRequests(cache: nil)
    let eventAddsJSON = requestItemJSON(
        ref: "dec_cal_add", cardVersion: "v1", title: "Add dinner", question: "Add to calendar?",
        needsJSON: #"[{"kind":"event","line":"Dinner · 19:00"}]"#, draftText: nil
    ).replacingOccurrences(
        of: #"[{"id":"send","label":"Send","outgoing":true},{"id":"discard","label":"Discard","role":"discard"}]"#,
        with: #"[{"id":"add","label":"Add to calendar","adds":true},{"id":"no","label":"No"}]"#)
    cards.read.apply(.succeeded(try parseRead(items: [eventAddsJSON]), dismissBaseNow))
    let ask = try #require(cards.ask("dec_cal_add"))

    // Once-only calendar adds routes to `.row` (detail), never inline, including after dismiss + Undo.
    #expect(ThreadRequestPresentation.evaluate(ask: ask, latestRef: ask.ref) == .row)
    let pairing = cards.pairing
    #expect(cards.dismissIndependentAppearance(ask))
    #expect(cards.undoDismissIndependentAppearance(ask.ref, pairing: pairing))
    #expect(ThreadRequestPresentation.evaluate(ask: ask, latestRef: ask.ref) == .row)
}
