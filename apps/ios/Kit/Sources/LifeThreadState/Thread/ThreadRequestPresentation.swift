import Foundation
import LifeWire

/// Pure presentation and stale-safeguard rules for rendering a request inside the Life thread (standalone or expanded
/// inside a grouped `items` block). Keeps send eligibility, everyday non-draft action eligibility, long-content
/// expansion, and destination details deterministic and unit-tested without duplicating `DraftCard`, `RequestCard`,
/// or `AskActionsSection`.
public enum ThreadRequestPresentation: Equatable, Sendable {
    public struct InlineDraft: Equatable, Sendable {
        public let ref: String
        public let cardVersion: String
        public let title: String
        public let reason: String?
        public let recipientName: String
        public let channelName: String
        public let isMail: Bool
        public let chatTarget: ChatPageTarget?
        public let replacesOlder: Bool
        /// Long drafts collapse in standalone thread arrivals until expanded so clipped words can never be sent.
        public let needsExpansionBeforeApproval: Bool
        public let collapsedPreview: String
    }

    public struct InlineAction: Equatable, Sendable {
        public enum Kind: Equatable, Sendable {
            case choice
            case payment
            case link
            case place
            case event
            case call
        }

        public let ref: String
        public let cardVersion: String
        public let kind: Kind
        public let title: String
        public let question: String?
        public let context: String?
        public let isMultiSelect: Bool
        public let takesNote: Bool
        public let hasOverflowActions: Bool
        public let hasBankApp: Bool
        public let hasPayCode: Bool
        public let hasVisual: Bool
        /// Long standalone prose collapses until expanded in place so clipped details never authorize an answer.
        public let needsExpansionBeforeApproval: Bool
        public let collapsedPreview: String
    }

    case inlineDraft(InlineDraft)
    case inlineAction(InlineAction)
    case row

    /// Action verb shown on the trailing pill of a collapsed or non-inline request in the Life thread
    /// (picked design `2026-12-25-thread-requests-vs-inline`, Variant A). Tapping only opens or expands; never sends.
    public enum Verb: String, Equatable, Sendable {
        case start = "Start"
        case choose = "Choose"
        case review = "Review"
        case answer = "Answer"
        case check = "Check"
    }

    /// Picks the verb for a thread request from its presentation and card shape.
    public static func verb(for ask: RequestThreadItem, presentation: Self) -> Verb {
        switch presentation {
        case .inlineDraft:
            return .review
        case .inlineAction(let info):
            switch info.kind {
            case .event: return .review
            case .payment: return .check
            case .choice, .link, .place, .call: return .choose
            }
        case .row:
            guard let card = ask.requestForOwner else { return .check }
            if card.plugin != nil { return .review }
            if card.isAboutWho { return .answer }
            if card.draft != nil || card.options.contains(where: { $0.outgoing == true }) { return .review }
            return .check
        }
    }

    /// One-line plain summary of what happened on a settled request (no strikethrough on the title).
    public static func settledSummary(for ask: RequestThreadItem) -> String? {
        if let closed = ask.closed {
            if let result = closed.purchaseResult {
                switch result.outcome {
                case .paid: return ask.asked?.purchase.map { "Paid \($0.total) to \($0.checkout.seller)" } ?? "Paid"
                case .bankCheck: return "Your bank wants a yes from you"
                case .unknown: return "This may have been paid"
                case .hand: return "See my computer"
                }
            }
            if closed.sent != nil {
                let recipient =
                    (ask.asked?.head?.name ?? ask.asked?.draft?.to
                    ?? ask.requestForOwner?.head?.name ?? ask.requestForOwner?.draft?.to)?
                    .trimmingCharacters(in: .whitespacesAndNewlines)
                if let recipient, !recipient.isEmpty { return "Sent to \(recipient)" }
                return "Sent"
            }
            if let line = ask.ownMessageLine { return line }
            if let withdrawn = closed.withdrawn {
                if let why = withdrawn.why?.trimmingCharacters(in: .whitespacesAndNewlines), !why.isEmpty {
                    return why
                }
                return "No longer needed"
            }
            if let ran = closed.ran {
                switch ran.result {
                case .done: return "Done"
                case .failed: return ran.error ?? "Failed"
                case .nothing, .unknown: return "Finished"
                }
            }
            if let answer = closed.answer {
                let pickedIDs = Set(answer.options)
                if let plugin = ask.asked?.plugin ?? ask.requestForOwner?.plugin,
                    let outcome = answer.options.lazy.compactMap(plugin.outcome(of:)).first
                {
                    return outcome
                }
                let options = closed.options ?? ask.asked?.options ?? []
                let labels = options.filter { pickedIDs.contains($0.id) }.map(\.label)
                if !labels.isEmpty { return labels.joined(separator: ", ") }
                if let note = answer.note?.trimmingCharacters(in: .whitespacesAndNewlines), !note.isEmpty {
                    return note
                }
                return "Answered"
            }
        }
        switch ask.state {
        case .settled: return "Done"
        case .later: return "Later"
        case .scheduled: return ask.requestForOwner?.scheduledFor.map { ScheduleWords.goes($0, now: .now) }
        case .underWay: return "Under way"
        case .waitingOnSomeone: return "Waiting on reply"
        case .outdated: return "No longer needed"
        case .needsYou, .unknown: return nil
        }
    }

    /// Standalone inline threshold: short drafts act in place immediately; longer drafts expand in place first.
    public static let maxImmediateCharacters = 280
    public static let maxImmediateBubbles = 2
    public static let maxImmediateNewlines = 4

    /// Standalone inline prose threshold for non-draft requests.
    public static let maxImmediateActionCharacters = 360
    public static let maxImmediateActionNewlines = 5

    private static let allowedActionGroups: Set<RequestForOwnerGroup> = [
        .agentQuestion, .yourMove, .ending,
    ]

    private static let allowedActionNeeds: Set<RequestForOwner.Need.Kind> = [
        .account, .amount, .qr, .text, .link, .place, .app, .event, .call,
    ]

    /// Evaluates whether `ask` is safe and complete to render inline in the thread (via the shared `DraftCard` for
    /// drafts, or via the shared `RequestCard` + `AskActionsSection` for everyday non-draft choices, payments, links,
    /// places, events and calls).
    /// Enforces one live revision (`latestRef == ask.ref`, `replacedBy == nil`, not withdrawn, not queued, not
    /// discarded), keeps any request with bound review files (`card.reviewFiles`) or context pictures gated via
    /// `CardFullScreenView`, and defers `sendBlocked`, plans, step/matter-ending options, `adds`/`looks`, hidden extra
    /// options, privileged, private, outgoing non-draft, or check-gated requests to detail.
    public static func evaluate(
        ask: RequestThreadItem,
        latestRef: String,
        isWithdrawn: Bool = false,
        isQueued: Bool = false,
        isDiscarded: Bool = false
    ) -> Self {
        guard ask.isAnswerable,
            !isWithdrawn,
            !isQueued,
            !isDiscarded,
            latestRef == ask.ref,
            let card = ask.requestForOwner,
            card.plugin == nil,
            (card.reviewFiles ?? []).isEmpty,
            card.replacedBy == nil,
            !card.isBrokenSetup,
            card.isPlan != true,
            card.planSteps.isEmpty,
            !card.options.contains(where: { $0.ends != nil || $0.adds == true || $0.looks == true }),
            RequestMediaGallery.contextPictures(card: card.ref, lifeLinks: card.lifeLinks).isEmpty
        else { return .row }

        if let draft = card.draft {
            return evaluateDraft(card: card, draft: draft)
        }
        return evaluateNonDraft(card: card)
    }

    private static func evaluateDraft(card: RequestForOwner, draft: RequestForOwner.Draft) -> Self {
        // Every send check and surface that lives outside `DraftCard` (`.matter` context) keeps the full request screen authoritative.
        guard draft.sendBlocked == nil,
            !card.isRecipientGuessed,
            card.networkIdentity?.isPartyGuessed != true,
            card.activeVisual == nil,
            !card.options.contains(where: { $0.closes?.matterOutcome == .closesMatter }),
            card.needParts.isEmpty,
            card.clips.isEmpty,
            !card.isSignIn,
            !card.isAdminRun, !card.isPurchase,
            !card.isMultiSelect,
            !card.options.contains(where: { $0.verifiesOwner == true || $0.unlocksHost == true || $0.takes != nil })
        else { return .row }

        // Inline drafts render via `DraftCard(context: .matter)`, which shows Send, Discard, Later, and up to two
        // extra quiet non-outgoing answers (or ••• when more than two). Only duplicate outgoing options or options
        // requiring unsupported input (`takes != nil`) stay on detail.
        let draftAnswers = DraftAnswers(
            options: card.options, askAgainAt: card.askAgainAt, isDebt: card.isPayment)
        let shownDraftOptionIDs = Set(
            [draftAnswers.send?.id, draftAnswers.discard?.id, draftAnswers.closes?.id].compactMap(\.self)
                + draftAnswers.others.map(\.id)
                + draftAnswers.menu.map(\.id)
        )
        let hasHiddenDraftOption =
            draftAnswers.send == nil
            || card.options.contains { option in
                !option.isPutOff
                    && !(option.role == .notYet && (option.askAgainAt ?? card.askAgainAt) == nil)
                    && !shownDraftOptionIDs.contains(option.id)
            }
        guard !hasHiddenDraftOption else { return .row }

        let recipientName = (card.head?.name ?? draft.to).trimmingCharacters(in: .whitespacesAndNewlines)
        guard !recipientName.isEmpty else { return .row }
        let hasOutgoingContent = !draft.bubbleWords.isEmpty || draft.reaction != nil || !(draft.files ?? []).isEmpty
        guard hasOutgoingContent else { return .row }

        let channelName = draft.isMail ? "Mail" : (card.head?.network ?? NetworkName.name(draft.channel))
        let title = card.title.trimmingCharacters(in: .whitespacesAndNewlines)
        let question = card.question.trimmingCharacters(in: .whitespacesAndNewlines)
        let reason = card.leadContext(beside: title) ?? (question.isEmpty || question == title ? nil : question)
        let totalCharacters = draft.bubbleWords.reduce(0) { $0 + $1.count }
        let totalNewlines = draft.bubbleWords.reduce(0) { $0 + $1.filter { $0 == "\n" }.count }
        let needsExpansion =
            totalCharacters > maxImmediateCharacters
            || draft.bubbleWords.count > maxImmediateBubbles
            || totalNewlines > maxImmediateNewlines
        let previewSource =
            draft.bubbleWords.first?.trimmingCharacters(in: .whitespacesAndNewlines)
            ?? draft.reaction
            ?? draft.files?.first?.name
            ?? ""

        return .inlineDraft(
            InlineDraft(
                ref: card.ref,
                cardVersion: card.cardVersion,
                title: title,
                reason: reason,
                recipientName: recipientName,
                channelName: channelName,
                isMail: draft.isMail,
                chatTarget: card.chatPage,
                replacesOlder: card.replaces != nil,
                needsExpansionBeforeApproval: needsExpansion,
                collapsedPreview: previewSource
            ))
    }

    private static func evaluateNonDraft(card: RequestForOwner) -> Self {
        guard allowedActionGroups.contains(card.group),
            !card.isAboutWho,
            !card.isSignIn,
            !card.isAdminRun, !card.isPurchase,
            !card.isRecipientGuessed,
            card.networkIdentity?.isPartyGuessed != true,
            card.clips.isEmpty,
            card.computerHandoff == nil,
            !card.options.contains(where: { $0.closes?.matterOutcome == .closesMatter })
        else { return .row }

        let needs = card.needs ?? []
        guard needs.allSatisfy({ allowedActionNeeds.contains($0.kind) }) else { return .row }

        let hasUnsupportedOption = card.options.contains { option in
            option.outgoing == true
                || option.signsIn == true
                || option.pays == true
                || option.runsAdmin == true
                || option.verifiesOwner == true
                || option.unlocksHost == true
                || option.showsComputer == true
                || option.role == .showOnComputer
                || option.role == .runCheck
                || option.role == .unknown
                || (option.takes != nil && option.takes != .note)
                || (card.isMultiSelect && option.takes != nil)
        }
        guard !hasUnsupportedOption else { return .row }

        let visibleMainOptions = card.options.filter { $0.takes != .person && card.showsInMainRow($0) }
        let overflowOptions = card.overflowMenuOptions
        let shownOptionIDs = Set(visibleMainOptions.map(\.id) + overflowOptions.map(\.id))
        let hasHiddenOption = card.options.contains { option in
            !option.isPutOff
                && !(option.role == .notYet && (option.askAgainAt ?? card.askAgainAt) == nil)
                && !shownOptionIDs.contains(option.id)
        }
        guard !hasHiddenOption else { return .row }
        if card.isMultiSelect {
            guard visibleMainOptions.contains(where: { $0.plainNo != true }) else { return .row }
        } else {
            guard !visibleMainOptions.isEmpty || !overflowOptions.isEmpty else { return .row }
        }

        let rawTitle = card.title.trimmingCharacters(in: .whitespacesAndNewlines)
        let rawQuestion = card.question.trimmingCharacters(in: .whitespacesAndNewlines)
        let title = rawTitle.isEmpty ? rawQuestion : rawTitle
        guard !title.isEmpty || !card.cardWords.isEmpty || !card.needParts.isEmpty else { return .row }

        let kind: InlineAction.Kind =
            if card.isPayment || card.payCode != nil || card.bankApp != nil {
                .payment
            } else if needs.contains(where: { $0.kind == .place }) {
                .place
            } else if needs.contains(where: { $0.kind == .link || $0.kind == .app }) {
                .link
            } else if needs.contains(where: { $0.kind == .event }) {
                .event
            } else if needs.contains(where: { $0.kind == .call }) {
                .call
            } else {
                .choice
            }

        let rawLeadQuestion = card.leadQuestion(beside: title, drawsPeople: true)
        let rawLeadContext = card.activeVisual == nil ? card.leadContext(beside: title) : nil
        // Call cards in the chat show title, one shortened line of what to ask, the number, and answers; the rest stays on its page.
        let leadQuestion: String? =
            if kind == .call {
                (rawLeadQuestion ?? rawLeadContext).map(ThreadNotification.plainPreview(of:))
            } else {
                rawLeadQuestion
            }
        let leadContext: String? = kind == .call ? nil : rawLeadContext
        let prose = [leadQuestion, leadContext].compactMap(\.self).joined(separator: "\n\n")
        let proseNewlines = prose.filter { $0 == "\n" }.count
        let needsExpansion =
            prose.count > maxImmediateActionCharacters || proseNewlines > maxImmediateActionNewlines
        let previewSource = leadContext.map(ThreadNotification.plainPreview(of:)) ?? leadQuestion ?? title

        return .inlineAction(
            InlineAction(
                ref: card.ref,
                cardVersion: card.cardVersion,
                kind: kind,
                title: title,
                question: leadQuestion,
                context: leadContext,
                isMultiSelect: card.isMultiSelect,
                takesNote: visibleMainOptions.contains { $0.takes == .note },
                hasOverflowActions: !overflowOptions.isEmpty,
                hasBankApp: card.bankApp != nil,
                hasPayCode: card.payCode != nil,
                hasVisual: card.activeVisual != nil,
                needsExpansionBeforeApproval: needsExpansion,
                collapsedPreview: previewSource
            ))
    }

    /// Reason shown above a standalone non-draft arrival when independent of the preceding turn.
    public static func standaloneReason(for ask: RequestThreadItem) -> String? {
        guard let card = ask.requestForOwner, card.plugin == nil else { return nil }
        let title = card.title.trimmingCharacters(in: .whitespacesAndNewlines)
        return card.leadContext(beside: title)
    }

    /// Whether `ask` draws the dedicated plugin approval card and row instead of an ordinary request.
    public static func isPluginCard(_ ask: RequestThreadItem) -> Bool {
        (ask.requestForOwner?.plugin ?? ask.asked?.plugin) != nil
    }
}
