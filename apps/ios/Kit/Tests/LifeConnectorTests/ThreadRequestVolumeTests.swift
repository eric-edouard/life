@testable import LifeMessaging
@testable import LifeReadState
@testable import LifeThreadState
@testable import LifeWire
import Foundation
import Testing
import Wire

// Plan 2026-12-24-conversation-requests (D4 volume, catch-up density, structured relationships, mixed urgency,
// replacements, chronological placement, quiet dismissal, and exact safeguards).

private let volNow = Date(timeIntervalSince1970: 1_766_500_000)

private func volJSONString(_ value: String) -> String {
    do {
        let data = try JSONEncoder().encode(value)
        return String(decoding: data, as: UTF8.self)
    } catch {
        return "\"\""
    }
}

private func volDraftJSON(
    ref: String,
    cardVersion: String = "v1",
    at: String = "2026-12-24T10:00:00.000Z",
    state: String = "needs_you",
    isOpen: Bool = true,
    title: String = "Reply to Dinner group",
    context: String? = "Avery asked about dessert.",
    to: String = "Dinner group",
    channel: String = "whatsapp",
    chatKey: String? = "group-1",
    bubbles: [String] = ["I can bring the dessert at seven."],
    matterID: String? = nil,
    matterName: String? = nil,
    matterImportant: Bool = false,
    agent: String? = nil,
    deadline: String? = nil,
    replaces: String? = nil,
    replacedBy: String? = nil,
    extraRequestFields: String = ""
) -> String {
    if !isOpen {
        return
            #"{"kind":"ask","ref":\#(volJSONString(ref)),"at":\#(volJSONString(at)),"state":\#(volJSONString(state)),"isOpen":false,"requestForOwner":{"title":\#(volJSONString(title))}}"#
    }
    var fields: [String] = [
        #""ref":\#(volJSONString(ref))"#,
        #""cardVersion":\#(volJSONString(cardVersion))"#,
        #""isWaitingOnOwner":true"#,
        #""group":"agent question""#,
        #""title":\#(volJSONString(title))"#,
        #""question":"Send this reply?""#,
        #""asker":"agent""#,
        #""options":[{"id":"send","label":"Send","outgoing":true},{"id":"discard","label":"Discard","role":"discard"}]"#,
        #""clips":[]"#,
        #""likelyPeople":[]"#,
        #""links":[]"#,
        #""needs":[]"#,
    ]
    if let context { fields.append(#""context":\#(volJSONString(context))"#) }
    if let chatKey {
        fields.append(
            #""networkIdentity":{"network":\#(volJSONString(channel)),"chat":\#(volJSONString(chatKey)),"name":\#(volJSONString(to))}"#
        )
    }
    if let matterID {
        let name = matterName ?? matterID
        let imp = matterImportant ? #","important":true"# : ""
        fields.append(#""matter":{"id":\#(volJSONString(matterID)),"name":\#(volJSONString(name))\#(imp)}"#)
    }
    if let agent { fields.append(#""agent":\#(volJSONString(agent))"#) }
    if let deadline { fields.append(#""deadline":\#(volJSONString(deadline))"#) }
    if let replaces { fields.append(#""replaces":\#(volJSONString(replaces))"#) }
    if let replacedBy { fields.append(#""replacedBy":\#(volJSONString(replacedBy))"#) }
    let bubblesJSON = "[" + bubbles.map(volJSONString).joined(separator: ",") + "]"
    fields.append(
        #""draft":{"to":\#(volJSONString(to)),"channel":\#(volJSONString(channel)),"bubbles":\#(bubblesJSON)}"#)
    let body = "{" + fields.joined(separator: ",") + extraRequestFields + "}"
    return
        #"{"kind":"ask","ref":\#(volJSONString(ref)),"at":\#(volJSONString(at)),"state":\#(volJSONString(state)),"isOpen":true,"requestForOwner":\#(body)}"#
}

private func volActionJSON(
    ref: String,
    cardVersion: String = "v1",
    at: String = "2026-12-24T10:00:00.000Z",
    title: String = "Pick transport",
    question: String = "Train or flight?",
    context: String? = "Train saves 35 EUR.",
    optionsJSON: String = #"[{"id":"train","label":"Train"},{"id":"flight","label":"Flight"}]"#,
    needsJSON: String = "[]",
    matterID: String? = nil,
    matterName: String? = nil,
    matterImportant: Bool = false,
    agent: String? = nil,
    deadline: String? = nil,
    extraRequestFields: String = ""
) -> String {
    var fields: [String] = [
        #""ref":\#(volJSONString(ref))"#,
        #""cardVersion":\#(volJSONString(cardVersion))"#,
        #""isWaitingOnOwner":true"#,
        #""group":"agent question""#,
        #""title":\#(volJSONString(title))"#,
        #""question":\#(volJSONString(question))"#,
        #""asker":"agent""#,
        #""options":\#(optionsJSON)"#,
        #""clips":[]"#,
        #""likelyPeople":[]"#,
        #""links":[]"#,
        #""needs":\#(needsJSON)"#,
    ]
    if let context { fields.append(#""context":\#(volJSONString(context))"#) }
    if let matterID {
        let name = matterName ?? matterID
        let imp = matterImportant ? #","important":true"# : ""
        fields.append(#""matter":{"id":\#(volJSONString(matterID)),"name":\#(volJSONString(name))\#(imp)}"#)
    }
    if let agent { fields.append(#""agent":\#(volJSONString(agent))"#) }
    if let deadline { fields.append(#""deadline":\#(volJSONString(deadline))"#) }
    let body = "{" + fields.joined(separator: ",") + extraRequestFields + "}"
    return
        #"{"kind":"ask","ref":\#(volJSONString(ref)),"at":\#(volJSONString(at)),"state":"needs_you","isOpen":true,"requestForOwner":\#(body)}"#
}

private func parseVolItems(_ jsons: [String]) throws -> [RequestThreadItem] {
    try ThreadRead.parsed(#"{"items":[\#(jsons.joined(separator: ","))]}"#).cards
}

private func volumeItem(_ ask: RequestThreadItem) -> ThreadRequestVolume.Item {
    ThreadRequestVolume.Item(
        ask: ask,
        presentation: ThreadRequestPresentation.evaluate(ask: ask, latestRef: ask.ref)
    )
}

private func volUTCCalendar() throws -> Calendar {
    var calendar = Calendar(identifier: .gregorian)
    calendar.timeZone = try #require(TimeZone(identifier: "UTC"))
    return calendar
}

@Test func zeroAndOneRequestOpenImmediatelyWhileLongDraftKeepsExpandGate() throws {
    #expect(ThreadRequestVolume.plan(items: [], isIndependentRun: true).isEmpty)

    let shortDraft = try #require(parseVolItems([volDraftJSON(ref: "dec_short")]).first)
    let shortChoice = try #require(parseVolItems([volActionJSON(ref: "dec_choice")]).first)
    let longText = String(repeating: "Confirming reservation, arrival details, and dessert plan for Friday. ", count: 6)
    let longDraft = try #require(parseVolItems([volDraftJSON(ref: "dec_long", bubbles: [longText])]).first)

    // Both grouped (`.items`) and standalone single short items open directly with zero extra taps.
    let groupedShort = ThreadRequestVolume.plan(items: [volumeItem(shortDraft)], isIndependentRun: false)
    #expect(groupedShort.map(\.mode) == [.expanded(requiresExpandGate: false)])
    #expect(groupedShort.map(\.header) == [.omitted])

    let standaloneChoice = ThreadRequestVolume.plan(items: [volumeItem(shortChoice)], isIndependentRun: true)
    #expect(standaloneChoice.map(\.mode) == [.expanded(requiresExpandGate: false)])
    #expect(standaloneChoice.map(\.header) == [.individual])

    // Long draft opens with its expand gate intact so clipped words can never authorize a send.
    let longPlan = ThreadRequestVolume.plan(items: [volumeItem(longDraft)], isIndependentRun: true)
    #expect(longPlan.map(\.mode) == [.expanded(requiresExpandGate: true)])
    #expect(longPlan.map(\.header) == [.individual])
}

@Test func twoShortIndependentDecisionsFitTogetherWhileLongOrTightSpaceFoldsSecond() throws {
    let first = try #require(
        parseVolItems([volDraftJSON(ref: "dec_a", to: "Nora", chatKey: "chat-a")]).first)
    let second = try #require(
        parseVolItems([volDraftJSON(ref: "dec_b", to: "Kit", chatKey: "chat-b")]).first)

    // Standard compact phone fits two short unrelated drafts, each keeping its own From Life header & actions.
    let bothFit = ThreadRequestVolume.plan(
        items: [volumeItem(first), volumeItem(second)],
        isIndependentRun: true,
        space: .standard
    )
    #expect(bothFit.map(\.mode) == [.expanded(requiresExpandGate: false), .expanded(requiresExpandGate: false)])
    #expect(bothFit.map(\.header) == [.individual, .individual])

    // Accessibility Dynamic Type scales content taller so the second folds cleanly instead of overflowing.
    let largeTextSpace = ThreadRequestSpace(availableHeight: 640, columnWidth: 360, textScale: 1.65)
    let foldedForType = ThreadRequestVolume.plan(
        items: [volumeItem(first), volumeItem(second)],
        isIndependentRun: true,
        space: largeTextSpace
    )
    #expect(foldedForType.map(\.mode) == [.expanded(requiresExpandGate: false), .compact])
    #expect(foldedForType.map(\.header) == [.sharedLead(label: nil), .omitted])

    // One long decision takes priority (with its expand gate) while the second folds.
    let longText = String(
        repeating: "Detailed schedule update and confirmation for the whole Friday evening. ", count: 6)
    let longFirst = try #require(
        parseVolItems([volDraftJSON(ref: "dec_long", to: "Nora", chatKey: "chat-a", bubbles: [longText])]).first)
    let longPlusShort = ThreadRequestVolume.plan(
        items: [volumeItem(longFirst), volumeItem(second)],
        isIndependentRun: true,
        space: .standard
    )
    #expect(longPlusShort.map(\.mode) == [.expanded(requiresExpandGate: true), .compact])
    #expect(longPlusShort.map(\.header) == [.sharedLead(label: nil), .omitted])

    // An urgent long draft still takes priority over a routine short draft rather than being skipped.
    let urgentLong = try #require(
        parseVolItems([
            volDraftJSON(
                ref: "dec_urgent_long", to: "Nora", chatKey: "chat-a", bubbles: [longText],
                deadline: "2026-12-24T12:00:00.000Z")
        ]).first)
    let routinePlusUrgentLong = ThreadRequestVolume.plan(
        items: [volumeItem(second), volumeItem(urgentLong)],
        isIndependentRun: true,
        space: .standard
    )
    #expect(routinePlusUrgentLong.map(\.mode) == [.compact, .expanded(requiresExpandGate: true)])
}

@Test func availableSpaceDrivesDensityAcrossCompactAndDuoWithoutArbitraryCountThreshold() throws {
    let drafts = try parseVolItems([
        volDraftJSON(ref: "dec_1", at: "2026-12-24T10:00:00.000Z", to: "Nora", chatKey: "c1"),
        volDraftJSON(ref: "dec_2", at: "2026-12-24T10:05:00.000Z", to: "Kit", chatKey: "c2"),
        volDraftJSON(ref: "dec_3", at: "2026-12-24T10:10:00.000Z", to: "Avery", chatKey: "c3"),
    ])
    let items = drafts.map { volumeItem($0) }

    // On compact iPhone, 3 short drafts exceed available reading height so 1 opens and 2 fold.
    let compactPlan = ThreadRequestVolume.plan(items: items, isIndependentRun: false, space: .standard)
    let compactExpanded = compactPlan.filter { if case .expanded = $0.mode { true } else { false } }.count
    #expect(compactExpanded == 1)
    #expect(compactPlan.map(\.ref) == ["dec_1", "dec_2", "dec_3"])

    // On wider, taller unfolded Duo, more decisions fit naturally with zero hardcoded count cutoff.
    let duoSpace = ThreadRequestSpace(availableHeight: 860, columnWidth: 680, textScale: 1.0)
    let duoPlan = ThreadRequestVolume.plan(items: items, isIndependentRun: false, space: duoSpace)
    let duoExpanded = duoPlan.filter { if case .expanded = $0.mode { true } else { false } }.count
    #expect(duoExpanded > compactExpanded)
    #expect(duoPlan.map(\.ref) == ["dec_1", "dec_2", "dec_3"])
}

@Test func structuredRelationshipsShareHeaderAndRepresentDistinctMattersBeforeSiblings() throws {
    // Two drafts on the same Matter share one From Life header labeled with the Matter's name.
    let sameMatter = try parseVolItems([
        volDraftJSON(
            ref: "dec_m1", to: "Nora", chatKey: "c1", matterID: "m_dinner", matterName: "Friday dinner"),
        volDraftJSON(
            ref: "dec_m2", to: "Kit", chatKey: "c2", matterID: "m_dinner", matterName: "Friday dinner"),
    ])
    let sharedMatterPlan = ThreadRequestVolume.plan(
        items: sameMatter.map { volumeItem($0) },
        isIndependentRun: true,
        space: .standard
    )
    #expect(sharedMatterPlan.map(\.header) == [.sharedLead(label: "Friday dinner"), .omitted])

    // Same registered agent groups structurally without ever surfacing raw agent IDs on screen.
    let sameAgent = try parseVolItems([
        volActionJSON(ref: "dec_ag1", agent: "internal-agent-42"),
        volActionJSON(ref: "dec_ag2", agent: "internal-agent-42"),
    ])
    let sharedAgentPlan = ThreadRequestVolume.plan(
        items: sameAgent.map { volumeItem($0) },
        isIndependentRun: true,
        space: .standard
    )
    #expect(sharedAgentPlan.map(\.header) == [.sharedLead(label: nil), .omitted])

    // When 2 of 3 equal-urgency items fit (Duo), distinct Matters open before a second sibling on the same Matter.
    let mixedMatters = try parseVolItems([
        volDraftJSON(ref: "dec_a1", to: "Nora", chatKey: "c1", matterID: "m_trip", matterName: "North Harbor"),
        volDraftJSON(ref: "dec_a2", to: "Kit", chatKey: "c2", matterID: "m_trip", matterName: "North Harbor"),
        volDraftJSON(ref: "dec_b1", to: "Avery", chatKey: "c3", matterID: "m_home", matterName: "Repairs"),
    ])
    let duoSpace = ThreadRequestSpace(availableHeight: 820, columnWidth: 680, textScale: 1.0)
    let represented = ThreadRequestVolume.plan(
        items: mixedMatters.map { volumeItem($0) },
        isIndependentRun: false,
        space: duoSpace
    )
    #expect(
        represented.map(\.mode) == [
            .expanded(requiresExpandGate: false),
            .compact,
            .expanded(requiresExpandGate: false),
        ])
    // Chronological / input order is preserved verbatim.
    #expect(represented.map(\.ref) == ["dec_a1", "dec_a2", "dec_b1"])
}

@Test func mixedUrgencyPromotesDeadlineAndImportantMatterInPlaceWithoutReordering() throws {
    let asks = try parseVolItems([
        volDraftJSON(ref: "dec_routine_1", at: "2026-12-24T09:00:00.000Z", to: "Nora", chatKey: "c1"),
        volDraftJSON(
            ref: "dec_important", at: "2026-12-24T09:10:00.000Z", to: "Kit", chatKey: "c2",
            matterID: "m_imp", matterName: "Tax filing", matterImportant: true),
        volDraftJSON(
            ref: "dec_later_deadline", at: "2026-12-24T09:20:00.000Z", to: "Avery", chatKey: "c3",
            deadline: "2026-12-25T18:00:00.000Z"),
        volDraftJSON(
            ref: "dec_urgent_deadline", at: "2026-12-24T09:30:00.000Z", to: "Studio North", chatKey: "c4",
            deadline: "2026-12-24T12:00:00.000Z"),
        volDraftJSON(ref: "dec_routine_2", at: "2026-12-24T09:40:00.000Z", to: "Market Cafe", chatKey: "c5"),
    ])

    let plan = ThreadRequestVolume.plan(
        items: asks.map { volumeItem($0) },
        isIndependentRun: true,
        space: .standard
    )
    // Earliest explicit wire deadline promotes in place; visual order stays chronological.
    #expect(
        plan.map(\.ref) == [
            "dec_routine_1", "dec_important", "dec_later_deadline", "dec_urgent_deadline", "dec_routine_2",
        ])
    #expect(
        plan.map(\.mode) == [
            .compact,
            .compact,
            .compact,
            .expanded(requiresExpandGate: false),
            .compact,
        ])
    #expect(plan.first?.header == .sharedLead(label: nil))
    #expect(plan.dropFirst().allSatisfy { $0.header == .omitted })

    // Without deadlines, owner-marked important matter wins over unmarked items without inventing importance.
    let noDeadlineAsks = try parseVolItems([
        volDraftJSON(ref: "dec_r1", to: "Nora", chatKey: "c1"),
        volDraftJSON(ref: "dec_r2", to: "Kit", chatKey: "c2"),
        volDraftJSON(
            ref: "dec_imp", to: "Avery", chatKey: "c3",
            matterID: "m_imp", matterName: "Passport", matterImportant: true),
    ])
    let impPlan = ThreadRequestVolume.plan(
        items: noDeadlineAsks.map { volumeItem($0) },
        isIndependentRun: false,
        space: .standard
    )
    #expect(impPlan.map(\.mode) == [.compact, .compact, .expanded(requiresExpandGate: false)])
}

@Test func largeBacklogKeepsEveryItemReachablePromotesUrgentAndPreservesSafeguards() throws {
    let sha = String(repeating: "d", count: 64)
    let proofField =
        #","reviewFiles":[{"index":0,"id":"file_\#(sha)","name":"contract.pdf","mime":"application/pdf","size":512,"sha256":"\#(sha)","available":true}]"#

    // 16 waiting requests: 1 urgent deadline at index 10, 1 proof-gated urgent item at index 3 (must stay `.row`),
    // and 14 routine drafts/actions across matters and chats.
    var jsons: [String] = []
    for i in 0..<16 {
        let minute = String(format: "%02d", i)
        let at = "2026-12-24T10:\(minute):00.000Z"
        if i == 3 {
            jsons.append(
                volDraftJSON(
                    ref: "dec_proof_\(i)", at: at, to: "Legal", chatKey: "c_\(i)",
                    deadline: "2026-12-24T11:00:00.000Z", extraRequestFields: proofField))
        } else if i == 10 {
            jsons.append(
                volDraftJSON(
                    ref: "dec_urgent_\(i)", at: at, to: "Clinic", chatKey: "c_\(i)",
                    deadline: "2026-12-24T11:30:00.000Z"))
        } else if i < 6 {
            jsons.append(
                volDraftJSON(
                    ref: "dec_trip_\(i)", at: at, to: "Host \(i)", chatKey: "c_\(i)",
                    matterID: "m_trip", matterName: "North Harbor"))
        } else {
            jsons.append(volActionJSON(ref: "dec_item_\(i)", at: at, title: "Decision \(i)"))
        }
    }

    let asks = try parseVolItems(jsons)
    let plan = ThreadRequestVolume.plan(
        items: asks.map { volumeItem($0) },
        isIndependentRun: true,
        space: .standard
    )

    // Zero invisible items and zero duplicates: all 16 stay in chronological order.
    #expect(plan.count == 16)
    #expect(Set(plan.map(\.ref)).count == 16)

    // Even with an earlier deadline, the proof-gated item stays `.row` (never bypasses reviewFiles safeguard).
    #expect(plan[3].ref == "dec_proof_3")
    #expect(plan[3].mode == .row)

    // The eligible urgent item promotes directly; all other inline-eligible items fold into compact rows.
    #expect(plan[10].ref == "dec_urgent_10")
    #expect(plan[10].mode == .expanded(requiresExpandGate: false))
    let compactCount = plan.filter { $0.mode == .compact }.count
    #expect(compactCount == 14)

    // Single shared From Life header for the whole run (no 16x separator spam).
    #expect(plan[0].header == .sharedLead(label: nil))
    #expect(plan.dropFirst().allSatisfy { $0.header == .omitted })
}

@MainActor @Test func replacementsDismissalPinnedEditsAndRunBoundariesPreservePlacement() throws {
    let calendar = try volUTCCalendar()
    let cards = ThreadRequests(cache: nil)

    // Replacement chain dec_1 -> dec_2 plus sibling dec_3 on Day 1, and dec_4 on Day 2.
    let v1 = volDraftJSON(
        ref: "dec_1", cardVersion: "v1", at: "2026-12-24T10:00:00.000Z", to: "Nora", chatKey: "c1",
        replacedBy: "dec_2")
    let v2 = volDraftJSON(
        ref: "dec_2", cardVersion: "v2", at: "2026-12-24T10:05:00.000Z", to: "Nora", chatKey: "c1",
        replaces: "dec_1")
    let sibling = volDraftJSON(
        ref: "dec_3", cardVersion: "v1", at: "2026-12-24T10:10:00.000Z", to: "Kit", chatKey: "c2")
    let nextDay = volDraftJSON(
        ref: "dec_4", cardVersion: "v1", at: "2026-12-25T09:00:00.000Z", to: "Avery", chatKey: "c3")
    let read = try ThreadRead.parsed(#"{"items":[\#(v1),\#(v2),\#(sibling),\#(nextDay)]}"#)
    cards.read.apply(.succeeded(read, volNow))

    // Standalone threadRows and grouped CardRow.resolved both collapse dec_1 -> dec_2 with zero duplicates.
    let rows = cards.threadRows { _ in false }
    #expect(rows.map(\.ref) == ["dec_2", "dec_3", "dec_4"])
    #expect(
        CardRow.resolved([.ask("dec_1"), .ask("dec_2"), .ask("dec_3")], latestRef: cards.latestRef(from:)) == [
            .ask("dec_2"), .ask("dec_3"),
        ])

    let timeline = ThreadTimeline(entries: [], lateReplies: { _ in [] }, calendar: calendar, requests: rows)
    let tightSpace = ThreadRequestSpace(availableHeight: 420, columnWidth: 360, textScale: 1.4)

    // Day boundary splits [dec_2, dec_3] from [dec_4]; parent standalonePlan stays pure (unaffected by typing/edits).
    cards.beginDraftEdit(
        .init(
            ref: "dec_3", title: "Kit", matter: nil,
            kind: .byHand(original: ["I can bring the dessert at seven."]), cardVersion: "v1"))
    cards.setDraftEditWords("Updated while typing")
    let daySplitPlan = ThreadRequestVolume.standalonePlan(
        for: timeline.lines,
        latestRef: cards.latestRef(from:),
        ask: cards.ask,
        isWithdrawn: cards.isWithdrawn,
        isQueued: cards.isQueued,
        isDiscarded: { _ in false },
        space: tightSpace
    )
    #expect(daySplitPlan["dec_2"]?.mode == .expanded(requiresExpandGate: false))
    #expect(daySplitPlan["dec_3"]?.mode == .compact)
    #expect(daySplitPlan["dec_4"]?.mode == .expanded(requiresExpandGate: false))
    #expect(daySplitPlan["dec_4"]?.header == .individual)
    cards.cancelDraftEdit()

    // Quietly dismissing dec_2 hides only dec_2 and promotes the last remaining Day 1 item (dec_3) to `.individual`.
    let ask2 = try #require(cards.ask("dec_2"))
    let pairing = cards.pairing
    #expect(cards.dismissIndependentAppearance(ask2))
    let dismissed = cards.dismissedIndependentRefs(among: rows)
    let afterDismiss = ThreadTimeline(
        entries: [], lateReplies: { _ in [] }, calendar: calendar, requests: rows,
        dismissedIndependent: dismissed)
    #expect(afterDismiss.lines.map(\.id) == ["ask dec_3", "ask dec_4"])
    let afterDismissPlan = ThreadRequestVolume.standalonePlan(
        for: afterDismiss.lines,
        latestRef: cards.latestRef(from:),
        ask: cards.ask,
        isWithdrawn: cards.isWithdrawn,
        isQueued: cards.isQueued,
        isDiscarded: { _ in false },
        space: tightSpace
    )
    #expect(afterDismissPlan["dec_3"]?.header == .individual)
    #expect(afterDismissPlan["dec_3"]?.mode == .expanded(requiresExpandGate: false))

    // Undo restores dec_2 at its exact chronological position.
    #expect(cards.undoDismissIndependentAppearance("dec_2", pairing: pairing))
    let afterUndo = ThreadTimeline(
        entries: [], lateReplies: { _ in [] }, calendar: calendar, requests: rows,
        dismissedIndependent: cards.dismissedIndependentRefs(among: rows))
    #expect(afterUndo.lines.map(\.id) == ["ask dec_2", "ask dec_3", "ask dec_4"])
}

@Test func rowStatePreservesManualOverridesLocalWorkAndFullDraftAcrossDensityChanges() {
    // 1. Manual expand and manual collapse survive sibling changes (compact <-> expanded).
    var manual = ThreadRequestRowState()
    #expect(!manual.isExpanded(plannedMode: .compact, isBusy: false, hasLocalState: false))
    #expect(manual.showsCompactHeader(plannedMode: .compact, isBusy: false, hasLocalState: false))

    let didExpand = manual.toggleCompact(plannedMode: .compact, isBusy: false, hasLocalState: false)
    #expect(didExpand)
    #expect(manual.manualOverride == .expanded)
    #expect(manual.isExpanded(plannedMode: .compact, isBusy: false, hasLocalState: false))
    #expect(!manual.requiresExpandGate(plannedMode: .expanded(requiresExpandGate: true), defaultGate: true))
    #expect(manual.isExpanded(plannedMode: .expanded(requiresExpandGate: true), isBusy: false, hasLocalState: false))
    #expect(
        manual.showsCompactHeader(
            plannedMode: .expanded(requiresExpandGate: false), isBusy: false, hasLocalState: false))

    // Manual collapse survives a sibling settling and freeing space.
    let didCollapse = manual.toggleCompact(
        plannedMode: .expanded(requiresExpandGate: false), isBusy: false, hasLocalState: false)
    #expect(didCollapse)
    #expect(manual.manualOverride == .collapsed)
    #expect(
        !manual.isExpanded(
            plannedMode: .expanded(requiresExpandGate: false), isBusy: false, hasLocalState: false))
    #expect(
        manual.showsCompactHeader(
            plannedMode: .expanded(requiresExpandGate: false), isBusy: false, hasLocalState: false))

    // A newer card version clears a prior manual collapse so fresh revisions resurface.
    manual.onCardVersionChanged()
    #expect(manual.manualOverride == nil)
    #expect(manual.isExpanded(plannedMode: .expanded(requiresExpandGate: false), isBusy: false, hasLocalState: false))

    // 2. Typed note, multi-select selection, or active draft edit pins an expanded row through `.compact` flips
    // and keeps it open after saving so it never snaps shut before Send.
    var active = ThreadRequestRowState()
    #expect(active.isExpanded(plannedMode: .expanded(requiresExpandGate: false), isBusy: false, hasLocalState: true))
    active.syncLocalPin(plannedMode: .compact, isBusy: false, hasLocalState: true)
    #expect(active.isExpanded(plannedMode: .compact, isBusy: false, hasLocalState: true))
    #expect(!active.showsCompactHeader(plannedMode: .compact, isBusy: false, hasLocalState: true))
    // Edit commits (busy), then lands as v2 (idle): stays pinned open with compact toggle available.
    active.onCardVersionChanged()
    #expect(active.isExpanded(plannedMode: .compact, isBusy: true, hasLocalState: false))
    #expect(active.isExpanded(plannedMode: .compact, isBusy: false, hasLocalState: false))
    #expect(active.showsCompactHeader(plannedMode: .compact, isBusy: false, hasLocalState: false))
    // Busy blocks collapse; idle allows manual collapse.
    let busyToggle = active.toggleCompact(plannedMode: .compact, isBusy: true, hasLocalState: false)
    #expect(!busyToggle)
    let idleToggle = active.toggleCompact(plannedMode: .compact, isBusy: false, hasLocalState: false)
    #expect(idleToggle)
    #expect(!active.isExpanded(plannedMode: .compact, isBusy: false, hasLocalState: false))

    // 3. Opened full draft / details survives a `.compact` flip without re-gating; Show less is gated on idle/not editing.
    var longDraft = ThreadRequestRowState()
    #expect(longDraft.requiresExpandGate(plannedMode: .expanded(requiresExpandGate: true), defaultGate: true))
    longDraft.expandFullContent()
    longDraft.syncLocalPin(plannedMode: .compact, isBusy: false, hasLocalState: false)
    #expect(longDraft.isExpanded(plannedMode: .compact, isBusy: false, hasLocalState: false))
    #expect(!longDraft.requiresExpandGate(plannedMode: .compact, defaultGate: true))
    let busyShowLess = longDraft.collapseFullContent(isBusy: true, isEditing: false)
    #expect(!busyShowLess)
    let editingShowLess = longDraft.collapseFullContent(isBusy: false, isEditing: true)
    #expect(!editingShowLess)
    let idleShowLess = longDraft.collapseFullContent(isBusy: false, isEditing: false)
    #expect(idleShowLess)
    #expect(!longDraft.isExpanded(plannedMode: .compact, isBusy: false, hasLocalState: false))
}

@MainActor @Test func chatSendsDraftActivityCoversAnsweringRevisingRedraftingAndStop() async throws {
    let cards = ThreadRequests(cache: nil)
    let chatItemJSON = volDraftJSON(ref: "dec_chat", cardVersion: "v1", to: "Nora", chatKey: "c1")
    let ask = try #require(parseVolItems([chatItemJSON]).first)
    let card = try #require(ask.requestForOwner)
    cards.read.apply(.succeeded(try ThreadRead.parsed(#"{"items":[\#(chatItemJSON)]}"#), volNow))

    var releaseSend: CheckedContinuation<ChatAnswerEnd, Never>?
    var sendStarted = false
    let sends = ChatSends(
        now: { volNow },
        newest: { _ in nil },
        answerSend: { _, _, _ in
            sendStarted = true
            return await withCheckedContinuation { releaseSend = $0 }
        }
    )

    // 1. In-flight draft send marks `isAnswering` and blocks quiet dismissal/collapse.
    let sendTask = Task { @MainActor in
        await sends.answerDraft(
            .card(AnswerRequest(ref: "dec_chat", options: ["send"], cardVersion: "v1")),
            ref: "dec_chat"
        )
    }
    for _ in 0..<50 where !sendStarted { try await Task.sleep(for: .milliseconds(5)) }
    let duringSend = sends.draftActivity(for: card)
    #expect(duringSend.isAnswering)
    #expect(
        !cards.canDismissIndependentAppearance(
            ask, isAnsweringDraft: duringSend.isAnswering, isRedrafting: duringSend.isRedrafting))

    // 2. Failing with `wroteSince` moves the draft into `redrafting`; Stop (`isChangeStopped`) unblocks it.
    var wroteFailure = ActionFailure(reason: "Nora wrote since", retry: .no, mayHaveHappened: false)
    wroteFailure.wrote = ActionFailure.Wrote(at: nil, by: "Nora", text: "Actually 8pm")
    releaseSend?.resume(returning: .answered(ref: "dec_chat", .failed(wroteFailure, steps: [])))
    _ = await sendTask.value

    let whileRedrafting = sends.draftActivity(for: card)
    #expect(!whileRedrafting.isAnswering)
    #expect(whileRedrafting.isRedrafting)
    #expect(
        !cards.canDismissIndependentAppearance(
            ask, isAnsweringDraft: whileRedrafting.isAnswering, isRedrafting: whileRedrafting.isRedrafting))

    sends.stopChange(of: card.ref, cardVersion: card.cardVersion)
    let afterStop = sends.draftActivity(for: card)
    #expect(!afterStop.isRedrafting)
    #expect(
        cards.canDismissIndependentAppearance(
            ask, isAnsweringDraft: afterStop.isAnswering, isRedrafting: afterStop.isRedrafting))

    // 3. In-flight `reviseDraft` clears the prior stop and blocks via `isRevising` + `isAnswering` until settled.
    sendStarted = false
    let reviseTask = Task { @MainActor in
        await sends.reviseDraft("dec_chat", words: "Make it warmer", cardVersion: "v1")
    }
    for _ in 0..<50 where !sendStarted { try await Task.sleep(for: .milliseconds(5)) }
    let duringRevise = sends.draftActivity(for: card)
    #expect(duringRevise.isRevising)
    #expect(duringRevise.isAnswering)
    #expect(duringRevise.isRedrafting)
    #expect(
        !cards.canDismissIndependentAppearance(
            ask,
            isAnsweringDraft: duringRevise.isAnswering || duringRevise.isRevising,
            isRedrafting: duringRevise.isRedrafting
        ))

    releaseSend?.resume(returning: .answered(ref: "dec_chat", .idle))
    _ = await reviseTask.value
    let afterRevise = sends.draftActivity(for: card)
    #expect(!afterRevise.isRevising)
    #expect(!afterRevise.isAnswering)
    #expect(!afterRevise.isRedrafting)
}

@Test func largeMixedTierBacklogKeepsDistinctRelationshipsLinearAndDeterministic() throws {
    // 120 items: 60 on the same Matter followed by 60 distinct/unrelated items in the same urgency tier.
    var jsons: [String] = []
    for i in 0..<120 {
        let hour = 10 + (i / 60)
        let minute = String(format: "%02d", i % 60)
        let at = "2026-12-24T\(hour):\(minute):00.000Z"
        if i < 60 {
            jsons.append(
                volDraftJSON(
                    ref: "dec_same_\(i)", at: at, to: "Guest \(i)", chatKey: "c_\(i)",
                    matterID: "m_shared", matterName: "Shared Matter"))
        } else {
            jsons.append(volActionJSON(ref: "dec_other_\(i)", at: at, title: "Other \(i)"))
        }
    }
    let asks = try parseVolItems(jsons)
    let duoSpace = ThreadRequestSpace(availableHeight: 860, columnWidth: 680, textScale: 1.0)
    let plan = ThreadRequestVolume.plan(
        items: asks.map(volumeItem),
        isIndependentRun: true,
        space: duoSpace
    )
    #expect(plan.count == 120)
    // First shared-matter item opens, second shared-matter item defers in favor of a distinct item at index 60.
    #expect(plan[0].mode == .expanded(requiresExpandGate: false))
    #expect(plan[1].mode == .compact)
    #expect(plan[60].mode == .expanded(requiresExpandGate: false))
}

@Test func matterPageListsEveryPendingRequestFirstExpandedOthersCompact() throws {
    let asks = try parseVolItems([
        volActionJSON(
            ref: "dec_call", title: "Call the movers before noon",
            deadline: "2026-12-28T11:00:00.000Z"),
        volDraftJSON(
            ref: "dec_lift", to: "Avery", chatKey: "c_avery",
            matterID: "matter_piano", matterName: "Move Rowan’s piano to the new flat",
            deadline: "2026-12-29T18:00:00.000Z"),
        volActionJSON(
            ref: "dec_zone", title: "Pick the resident zone"),
    ])
    let plan = ThreadRequestVolume.planForMatter(items: asks.map(volumeItem))
    #expect(plan.map(\.ref) == ["dec_call", "dec_lift", "dec_zone"])
    #expect(
        plan.map(\.mode) == [
            .expanded(requiresExpandGate: false),
            .compact,
            .compact,
        ])
}

@Test func matterPageKeepsNonInlineRowAsRowAndExpandsFirstInlineWithExpandGate() throws {
    let longText = String(repeating: "Detailed paragraph about the piano lift terms. ", count: 20)
    let asks = try parseVolItems([
        volActionJSON(
            ref: "dec_computer",
            title: "Solve site verification",
            question: "Complete the check on your computer.",
            optionsJSON: #"[{"id":"done","label":"Done","showsComputer":true}]"#),
        volDraftJSON(
            ref: "dec_long_draft", to: "Avery", chatKey: "c_avery",
            bubbles: [longText],
            matterID: "matter_piano", matterName: "Move Rowan’s piano to the new flat"),
        volActionJSON(ref: "dec_follow", title: "Confirm parking permit"),
    ])
    let plan = ThreadRequestVolume.planForMatter(items: asks.map(volumeItem))
    #expect(plan.map(\.ref) == ["dec_computer", "dec_long_draft", "dec_follow"])
    #expect(
        plan.map(\.mode) == [
            .row,
            .expanded(requiresExpandGate: true),
            .compact,
        ])
}

@Test func peerLinkOutgoingRowUsesReviewVerb() throws {
    let peerLink = try #require(
        parseVolItems([
            volActionJSON(
                ref: "dec_peer_link",
                title: "Share reply with Avery’s Life",
                question: "Send this answer?",
                optionsJSON:
                    #"[{"id":"send","label":"Send answer","outgoing":true},{"id":"decline","label":"Don’t share","role":"decline"}]"#
            )
        ]).first)
    let presentation = ThreadRequestPresentation.evaluate(ask: peerLink, latestRef: peerLink.ref)
    #expect(presentation == .row)
    #expect(ThreadRequestPresentation.verb(for: peerLink, presentation: presentation) == .review)
}
