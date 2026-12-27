import Foundation
import LifeWire

/// Available reading space in the Life thread, used by `ThreadRequestVolume` to size standalone and grouped request
/// density from actual content and viewport geometry rather than hardcoded count cutoffs.
public struct ThreadRequestSpace: Equatable, Sendable {
    /// Resting unobstructed reading height of the thread viewport in points.
    public let availableHeight: Double
    /// Available thread column width in points.
    public let columnWidth: Double
    /// Relative Dynamic Type scale (`1.0` at `.large`, larger at xLarge and accessibility sizes).
    public let textScale: Double

    /// Baseline compact phone reading space used before initial geometry arrives or in headless checks.
    public static let standard = Self(availableHeight: 640, columnWidth: 360, textScale: 1.0)

    public init(availableHeight: Double, columnWidth: Double, textScale: Double = 1.0) {
        self.availableHeight = max(240, availableHeight)
        self.columnWidth = max(220, columnWidth)
        self.textScale = max(0.85, textScale)
    }

    /// Vertical reading budget for immediately expanded requests within one arrival run or grouped block.
    public var readingBudget: Double {
        max(240, availableHeight * 0.85)
    }
}

/// Shared pure volume planner for both standalone request runs in `ThreadTimeline` and grouped `.items` blocks in
/// `CardList` (plan 2026-12-24-conversation-requests, D4).
/// Uses only existing wire relationships (`matterID`, `chatPage`, `agent`), existing urgency signals (`deadline`,
/// owner-marked `shownMatter?.important`), existing order, and actual available space — never arbitrary count
/// thresholds, invented importance, blanket approvals, or extra calls.
public enum ThreadRequestVolume {
    /// Existing structured relationship connecting related requests without guessing from prose.
    public enum Relationship: Equatable, Hashable, Sendable {
        case matter(String)
        case chat(ChatPageTarget)
        case agent(String)
    }

    public struct Item: Equatable, Sendable {
        public let ask: RequestThreadItem
        public let presentation: ThreadRequestPresentation

        public init(
            ask: RequestThreadItem,
            presentation: ThreadRequestPresentation
        ) {
            self.ask = ask
            self.presentation = presentation
        }
    }

    public enum Mode: Equatable, Sendable {
        /// Render inline body directly; `requiresExpandGate` preserves clipped-preview safeguards for long content.
        case expanded(requiresExpandGate: Bool)
        /// Fold into the shared compact expandable row that expands in place into the same inline body.
        case compact
        /// Check-gated, proof-bound, closed, or non-inline request: stays on `ItemRow`.
        case row
    }

    public enum Header: Equatable, Sendable {
        /// Solo independent arrival or unrelated expanded decision: own `From Life <time>` header and dismiss control.
        case individual
        /// First item of a multi-item independent run sharing one `From Life` header (never blanket-dismissed).
        case sharedLead(label: String?)
        /// Attached to preceding turn, grouped inside `CardList`, or subsequent item in a shared independent run.
        case omitted
    }

    public struct Entry: Equatable, Sendable {
        public let ref: String
        public let presentation: ThreadRequestPresentation
        public let mode: Mode
        public let header: Header
        public let relationship: Relationship?
        public let estimatedHeight: Double
        /// True when this request is the only open request in its run or block (its verb pill renders cream/primary).
        public let isSoloOpen: Bool

        public init(
            ref: String,
            presentation: ThreadRequestPresentation,
            mode: Mode,
            header: Header,
            relationship: Relationship?,
            estimatedHeight: Double,
            isSoloOpen: Bool = false
        ) {
            self.ref = ref
            self.presentation = presentation
            self.mode = mode
            self.header = header
            self.relationship = relationship
            self.estimatedHeight = estimatedHeight
            self.isSoloOpen = isSoloOpen
        }
    }

    private struct Candidate {
        let index: Int
        let item: Item
        let relationship: Relationship?
        let compactHeight: Double
        let expandedHeight: Double
        let urgency: Urgency
    }

    /// Strictly derived from explicit wire signals (`deadline` and owner-marked `important` matter); never invented.
    private struct Urgency: Comparable {
        let tier: Int
        let deadline: Date
        let originalIndex: Int

        static func of(_ card: RequestForOwner?, index: Int) -> Self {
            if let deadline = card?.deadline {
                return Self(tier: 0, deadline: deadline, originalIndex: index)
            }
            if card?.shownMatter?.important == true {
                return Self(tier: 1, deadline: .distantFuture, originalIndex: index)
            }
            return Self(tier: 2, deadline: .distantFuture, originalIndex: index)
        }

        static func < (lhs: Self, rhs: Self) -> Bool {
            if lhs.tier != rhs.tier { return lhs.tier < rhs.tier }
            if lhs.deadline != rhs.deadline { return lhs.deadline < rhs.deadline }
            return lhs.originalIndex < rhs.originalIndex
        }
    }

    /// Extracts the strongest existing structured relationship from wire fields alone.
    public static func relationship(of card: RequestForOwner) -> Relationship? {
        if let matterID = card.matterID { return .matter(matterID) }
        if let chat = card.chatPage { return .chat(chat) }
        if let agent = card.agent { return .agent(agent) }
        return nil
    }

    /// Shared user-facing label when every item in a multi-item run belongs to the same named Matter or chat.
    /// Never surfaces internal agent IDs or system names.
    public static func sharedRelationshipLabel(of asks: [RequestThreadItem]) -> String? {
        guard asks.count >= 2 else { return nil }
        let cards = asks.compactMap(\.requestForOwner)
        guard cards.count == asks.count, let first = cards.first, let shared = relationship(of: first),
            cards.allSatisfy({ relationship(of: $0) == shared })
        else { return nil }
        switch shared {
        case .matter:
            return cards.compactMap { $0.shownMatter?.name.trimmingCharacters(in: .whitespacesAndNewlines) }
                .first { !$0.isEmpty }
        case .chat:
            return cards.compactMap {
                ($0.head?.name ?? $0.draft?.to)?.trimmingCharacters(in: .whitespacesAndNewlines)
            }.first { !$0.isEmpty }
        case .agent:
            return nil
        }
    }

    /// Plans display density (`expanded` vs `compact` vs `row`) and `From Life` header grouping for one contiguous
    /// run of standalone requests or one grouped `.items` list. Preserves the input order verbatim.
    public static func plan(
        items: [Item],
        otherRowsCount: Int = 0,
        isIndependentRun: Bool = false,
        space: ThreadRequestSpace = .standard
    ) -> [Entry] {
        guard !items.isEmpty else { return [] }

        let candidates = items.enumerated().map { index, item in
            let card = item.ask.requestForOwner
            return Candidate(
                index: index,
                item: item,
                relationship: card.flatMap(relationship(of:)),
                compactHeight: compactHeight(for: item.presentation, space: space),
                expandedHeight: expandedHeight(for: item.ask, presentation: item.presentation, space: space),
                urgency: Urgency.of(card, index: index)
            )
        }

        let expandedIndices = selectExpandedIndices(
            candidates: candidates,
            otherRowsCount: otherRowsCount,
            space: space
        )

        let modes: [Mode] = candidates.map { candidate in
            switch candidate.item.presentation {
            case .inlineDraft(let info):
                expandedIndices.contains(candidate.index)
                    ? .expanded(requiresExpandGate: info.needsExpansionBeforeApproval)
                    : .compact
            case .inlineAction(let info):
                expandedIndices.contains(candidate.index)
                    ? .expanded(requiresExpandGate: info.needsExpansionBeforeApproval)
                    : .compact
            case .row:
                .row
            }
        }

        let headers = assignHeaders(
            candidates: candidates,
            modes: modes,
            isIndependentRun: isIndependentRun
        )

        let openCount = candidates.filter { $0.item.ask.isAnswerable }.count + otherRowsCount
        return candidates.map { candidate in
            let mode = modes[candidate.index]
            let height: Double =
                if case .expanded = mode { candidate.expandedHeight } else { candidate.compactHeight }
            return Entry(
                ref: candidate.item.ask.ref,
                presentation: candidate.item.presentation,
                mode: mode,
                header: headers[candidate.index],
                relationship: candidate.relationship,
                estimatedHeight: height,
                isSoloOpen: candidate.item.ask.isAnswerable && openCount == 1
            )
        }
    }

    /// Plans matter-page request density: the first inline-eligible request opens in place, every subsequent one folds
    /// into a compact row with a chevron, and non-inline requests stay rows. Preserves input order verbatim.
    public static func planForMatter(items: [Item]) -> [Entry] {
        var didExpandFirst = false
        return items.map { item in
            let mode: Mode
            switch item.presentation {
            case .inlineDraft(let info):
                if !didExpandFirst {
                    didExpandFirst = true
                    mode = .expanded(requiresExpandGate: info.needsExpansionBeforeApproval)
                } else {
                    mode = .compact
                }
            case .inlineAction(let info):
                if !didExpandFirst {
                    didExpandFirst = true
                    mode = .expanded(requiresExpandGate: info.needsExpansionBeforeApproval)
                } else {
                    mode = .compact
                }
            case .row:
                mode = .row
            }
            return Entry(
                ref: item.ask.ref,
                presentation: item.presentation,
                mode: mode,
                header: .omitted,
                relationship: item.ask.requestForOwner.flatMap(relationship(of:)),
                estimatedHeight: 0
            )
        }
    }

    /// Plans density across every contiguous `.request` run in `lines`, breaking runs on turns, day boundaries, and
    /// attached-vs-independent boundaries while keeping chronological order and `turnID`s unchanged.
    public static func standalonePlan(
        for lines: [ThreadTimeline.Line],
        latestRef: (String) -> String,
        ask: (String) -> RequestThreadItem?,
        isWithdrawn: (String) -> Bool,
        isQueued: (String) -> Bool,
        isDiscarded: (RequestForOwner) -> Bool,
        space: ThreadRequestSpace = .standard
    ) -> [String: Entry] {
        var planned: [String: Entry] = [:]
        var runItems: [Item] = []
        var runIsIndependent = false

        func flushRun() {
            guard !runItems.isEmpty else { return }
            for entry in plan(items: runItems, isIndependentRun: runIsIndependent, space: space) {
                planned[entry.ref] = entry
            }
            runItems.removeAll(keepingCapacity: true)
        }

        for line in lines {
            guard case .request(let item, let day, _, let isIndependent) = line else {
                flushRun()
                continue
            }
            if !runItems.isEmpty, day != nil || isIndependent != runIsIndependent {
                flushRun()
            }
            if runItems.isEmpty {
                runIsIndependent = isIndependent
            }
            let liveRef = latestRef(item.ref)
            let live = ask(liveRef) ?? item
            let discarded = live.requestForOwner.map(isDiscarded) ?? false
            let presentation = ThreadRequestPresentation.evaluate(
                ask: live,
                latestRef: liveRef,
                isWithdrawn: isWithdrawn(liveRef),
                isQueued: isQueued(liveRef),
                isDiscarded: discarded
            )
            runItems.append(Item(ask: live, presentation: presentation))
        }
        flushRun()
        return planned
    }

    // MARK: - Selection and Header Assignment

    private static func selectExpandedIndices(
        candidates: [Candidate],
        otherRowsCount: Int,
        space: ThreadRequestSpace
    ) -> Set<Int> {
        let eligible = candidates.filter { $0.item.presentation != .row }
        guard !eligible.isEmpty else { return [] }

        let budget = space.readingBudget
        let rowGap = 10.0
        let expandedGap = 20.0
        let compactRowsHeight =
            candidates.reduce(0.0) { $0 + $1.compactHeight }
            + Double(otherRowsCount) * compactRowHeight(space: space)
            + Double(max(0, candidates.count + otherRowsCount - 1)) * rowGap
        // Cap compact-row reservation at half the reading budget so a large backlog still leaves room to open its
        // highest-priority actionable decision directly without collapsing everything.
        let reservedCompact = min(compactRowsHeight, budget * 0.5)
        var used = reservedCompact
        var expanded = Set<Int>()
        var expandedRelationships = Set<Relationship>()

        func incrementalCost(for candidate: Candidate) -> Double {
            let delta = max(0, candidate.expandedHeight - candidate.compactHeight)
            return delta + (expanded.isEmpty ? 0 : expandedGap)
        }

        // 1. Rank inline-eligible items strictly by wire urgency (deadline, important matter, existing order).
        let ranked = eligible.sorted { $0.urgency < $1.urgency }

        // Precompute per-tier remaining counts so checking whether a distinct decision exists later in the same tier
        // stays O(1) per candidate instead of scanning the tail quadratically.
        var tierTotal: [Int: Int] = [:]
        var tierRelCount: [Int: [Relationship: Int]] = [:]
        for candidate in ranked {
            tierTotal[candidate.urgency.tier, default: 0] += 1
            if let rel = candidate.relationship {
                tierRelCount[candidate.urgency.tier, default: [:]][rel, default: 0] += 1
            }
        }

        var deferredSameRelationship: [Candidate] = []
        for candidate in ranked {
            let tier = candidate.urgency.tier
            tierTotal[tier, default: 0] -= 1
            if let rel = candidate.relationship {
                tierRelCount[tier, default: [:]][rel, default: 0] -= 1
            }
            let cost = incrementalCost(for: candidate)
            if let rel = candidate.relationship, expandedRelationships.contains(rel) {
                let remainingInTier = tierTotal[tier, default: 0]
                let remainingSameRel = tierRelCount[tier]?[rel] ?? 0
                if remainingInTier > remainingSameRel {
                    deferredSameRelationship.append(candidate)
                    continue
                }
            }
            if expanded.isEmpty || used + cost <= budget {
                used += cost
                expanded.insert(candidate.index)
                if let rel = candidate.relationship { expandedRelationships.insert(rel) }
            }
        }

        // 2. If space remains after representing distinct decisions, siblings from the same relationship can also open.
        for candidate in deferredSameRelationship {
            let cost = incrementalCost(for: candidate)
            if used + cost <= budget {
                used += cost
                expanded.insert(candidate.index)
            }
        }

        return expanded
    }

    private static func assignHeaders(
        candidates: [Candidate],
        modes: [Mode],
        isIndependentRun: Bool
    ) -> [Header] {
        guard isIndependentRun else {
            return Array(repeating: .omitted, count: candidates.count)
        }
        if candidates.count == 1 {
            return [.individual]
        }

        let allExpanded = modes.allSatisfy {
            if case .expanded = $0 { return true }
            return false
        }
        var seenRelationships = Set<Relationship>()
        let hasSharedRelationship = candidates.contains { candidate in
            guard let rel = candidate.relationship else { return false }
            return !seenRelationships.insert(rel).inserted
        }

        // Two or more unrelated decisions that all fit expanded keep their own individual `From Life <time>` headers.
        if allExpanded, !hasSharedRelationship {
            return Array(repeating: .individual, count: candidates.count)
        }

        let label = sharedRelationshipLabel(of: candidates.map(\.item.ask))
        return candidates.indices.map { $0 == 0 ? .sharedLead(label: label) : .omitted }
    }

    // MARK: - Content Footprint Estimation

    /// What a request's card adds above and below its row (`threadRequestCard`), and at its sides.
    private static let cardRoom = 20.0
    private static let cardSides = 32.0

    private static func compactRowHeight(space: ThreadRequestSpace) -> Double {
        max(44, 48 * space.textScale) + cardRoom
    }

    private static func compactHeight(
        for presentation: ThreadRequestPresentation,
        space: ThreadRequestSpace
    ) -> Double {
        switch presentation {
        case .inlineDraft, .inlineAction: max(44, 56 * space.textScale) + cardRoom
        case .row: compactRowHeight(space: space)
        }
    }

    private static func expandedHeight(
        for ask: RequestThreadItem,
        presentation: ThreadRequestPresentation,
        space: ThreadRequestSpace
    ) -> Double {
        guard let card = ask.requestForOwner else {
            return compactRowHeight(space: space)
        }
        let lineHeight = 22.0 * space.textScale
        let charsPerLine = max(18.0, (space.columnWidth - cardSides) / (8.2 * space.textScale))

        switch presentation {
        case .inlineDraft(let info):
            return draftHeight(card: card, info: info, lineHeight: lineHeight, charsPerLine: charsPerLine, space: space)
        case .inlineAction(let info):
            return actionHeight(
                card: card, info: info, lineHeight: lineHeight, charsPerLine: charsPerLine, space: space)
        case .row:
            return compactRowHeight(space: space)
        }
    }

    private static func draftHeight(
        card: RequestForOwner,
        info: ThreadRequestPresentation.InlineDraft,
        lineHeight: Double,
        charsPerLine: Double,
        space: ThreadRequestSpace
    ) -> Double {
        var height = (space.textScale >= 1.35 ? 96.0 : 56.0) * space.textScale
        if let reason = info.reason, !reason.isEmpty {
            height += wrappedLines(reason, charsPerLine: charsPerLine) * lineHeight + 12.0
        }
        if let draft = card.draft {
            let bubbleChars = max(14.0, (space.columnWidth * 0.72 - 28.0) / (8.0 * space.textScale))
            for bubble in draft.bubbleWords {
                height += wrappedLines(bubble, charsPerLine: bubbleChars) * lineHeight + 22.0
            }
            if draft.quoted != nil { height += 52.0 * space.textScale }
            if let files = draft.files, !files.isEmpty { height += Double(files.count) * 44.0 }
            if draft.reaction != nil { height += 36.0 }
        }
        height += 56.0 + 32.0
        return height
    }

    private static func actionHeight(
        card: RequestForOwner,
        info: ThreadRequestPresentation.InlineAction,
        lineHeight: Double,
        charsPerLine: Double,
        space: ThreadRequestSpace
    ) -> Double {
        let headerLines = wrappedLines(info.title, charsPerLine: max(14.0, charsPerLine - 8.0))
        var height = max(52.0, headerLines * lineHeight + 26.0) * min(space.textScale, 1.4)
        if let question = info.question, !question.isEmpty {
            height += wrappedLines(question, charsPerLine: charsPerLine) * lineHeight + 8.0
        }
        if let context = info.context, !context.isEmpty {
            height += wrappedLines(context, charsPerLine: charsPerLine) * lineHeight + 8.0
        }
        if info.hasVisual { height += 200.0 }
        for part in card.needParts {
            switch part {
            case .payCode(_, let rows):
                height += 160.0 + Double(rows.count) * 44.0 * space.textScale
            case .rows(let rows), .event(let rows):
                height += Double(max(1, rows.count)) * 44.0 * space.textScale
            case .amount:
                height += 48.0 * space.textScale
            case .place:
                height += 130.0
            case .link, .call, .code, .command:
                height += 72.0
            }
        }
        if info.hasBankApp { height += 52.0 }
        if info.takesNote { height += 52.0 }
        let mainOptionCount = card.options.filter { $0.takes != .person && card.showsInMainRow($0) }.count
        if info.isMultiSelect {
            height += Double(max(1, mainOptionCount)) * 46.0 + 52.0
        } else {
            let rows = max(1, (mainOptionCount + 1) / 2)
            height += Double(rows) * 52.0
        }
        height += 28.0
        return height
    }

    private static func wrappedLines(_ text: String, charsPerLine: Double) -> Double {
        let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else { return 0 }
        return trimmed.split(separator: "\n", omittingEmptySubsequences: false).reduce(0.0) { total, paragraph in
            total + max(1.0, ceil(Double(paragraph.count) / charsPerLine))
        }
    }
}

/// Pure row-local expansion and pinning state for an inline thread request (draft or action).
/// Keeps manual collapse/expand overrides intact across sibling changes and pins locally active work (typed notes,
/// selections, active draft edits, opened full drafts, or in-flight actions/sends) without parent observation.
public struct ThreadRequestRowState: Equatable, Sendable {
    public enum ManualOverride: Equatable, Sendable {
        case expanded
        case collapsed
    }

    public var manualOverride: ManualOverride?
    public var isFullContentExpanded: Bool
    /// Latched when an expanded row survives a `.compact` flip due to local work, so finishing an edit/save does not
    /// abruptly fold the row before the owner can tap Send or act on it.
    public var isPinnedOpen: Bool

    public init(
        manualOverride: ManualOverride? = nil,
        isFullContentExpanded: Bool = false,
        isPinnedOpen: Bool = false
    ) {
        self.manualOverride = manualOverride
        self.isFullContentExpanded = isFullContentExpanded
        self.isPinnedOpen = isPinnedOpen
    }

    public func isExpanded(
        plannedMode: ThreadRequestVolume.Mode,
        isBusy: Bool,
        hasLocalState: Bool
    ) -> Bool {
        if isBusy { return true }
        switch manualOverride {
        case .expanded: return true
        case .collapsed: return false
        case nil:
            if hasLocalState || isFullContentExpanded || isPinnedOpen { return true }
            if case .expanded = plannedMode { return true }
            return false
        }
    }

    public func showsCompactHeader(
        plannedMode: ThreadRequestVolume.Mode,
        isBusy: Bool,
        hasLocalState: Bool
    ) -> Bool {
        if !isExpanded(plannedMode: plannedMode, isBusy: isBusy, hasLocalState: hasLocalState) {
            return true
        }
        if manualOverride != nil { return true }
        if case .compact = plannedMode {
            return isPinnedOpen && !isBusy && !hasLocalState && !isFullContentExpanded
        }
        return false
    }

    /// Whether an expanded body still gates long content behind "Show full draft" / "Show details".
    public func requiresExpandGate(
        plannedMode: ThreadRequestVolume.Mode,
        defaultGate: Bool
    ) -> Bool {
        if isFullContentExpanded || manualOverride == .expanded { return false }
        if case .expanded(let gate) = plannedMode { return gate }
        return defaultGate
    }

    /// Toggles the compact header row. Ignored when collapsing while busy.
    @discardableResult
    public mutating func toggleCompact(
        plannedMode: ThreadRequestVolume.Mode,
        isBusy: Bool,
        hasLocalState: Bool
    ) -> Bool {
        let currentlyExpanded = isExpanded(
            plannedMode: plannedMode, isBusy: isBusy, hasLocalState: hasLocalState)
        if currentlyExpanded && isBusy { return false }
        if currentlyExpanded {
            manualOverride = .collapsed
            isPinnedOpen = false
        } else {
            manualOverride = .expanded
        }
        return true
    }

    public mutating func expandFullContent() {
        isFullContentExpanded = true
    }

    /// Collapses a long gated body back to its preview (or compact row if siblings folded it). Ignored while busy or editing.
    @discardableResult
    public mutating func collapseFullContent(isBusy: Bool, isEditing: Bool = false) -> Bool {
        guard !isBusy, !isEditing else { return false }
        isFullContentExpanded = false
        isPinnedOpen = false
        return true
    }

    /// Latches `isPinnedOpen` when local activity keeps an expanded row open through a `.compact` density change.
    public mutating func syncLocalPin(
        plannedMode: ThreadRequestVolume.Mode,
        isBusy: Bool,
        hasLocalState: Bool
    ) {
        guard case .compact = plannedMode else { return }
        if (isBusy || hasLocalState || isFullContentExpanded),
            isExpanded(plannedMode: plannedMode, isBusy: isBusy, hasLocalState: hasLocalState)
        {
            isPinnedOpen = true
        }
    }

    /// A newer card version on the same ref clears a prior manual collapse so fresh revisions are not stuck hidden,
    /// while preserving open/pinned state so a saved hand-edit never snaps shut before Send.
    public mutating func onCardVersionChanged() {
        if manualOverride == .collapsed { manualOverride = nil }
    }
}
