import Foundation
import LifeWire

/// Pure presentation and stale-safeguard rules for rendering a request inside the Life thread (standalone or expanded
/// inside a grouped `items` block). Keeps send eligibility, long-draft expansion, and destination details deterministic
/// and unit-tested without duplicating `DraftView` or `DraftCard`.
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

    case inlineDraft(InlineDraft)
    case row

    /// Standalone inline threshold: short drafts act in place immediately; longer drafts expand in place first.
    public static let maxImmediateCharacters = 280
    public static let maxImmediateBubbles = 2
    public static let maxImmediateNewlines = 4

    /// Evaluates whether `ask` is safe and complete to render via the shared `DraftCard` inline in the thread.
    /// Enforces one live revision (`latestRef == ask.ref`, `replacedBy == nil`, not withdrawn, not queued, not
    /// discarded) and defers drafts with unresolved checks or non-draft surfaces to `CardFullScreenView`.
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
            card.replacedBy == nil,
            !card.isBrokenSetup,
            let draft = card.draft
        else { return .row }

        // Every send check and surface that lives outside `DraftCard` keeps the full request screen authoritative.
        guard !card.isRecipientGuessed,
            card.networkIdentity?.isPartyGuessed != true,
            card.activeVisual == nil,
            !card.hasMatterEndingOption,
            card.needParts.isEmpty,
            card.clips.isEmpty,
            !card.isSignIn,
            !card.isAdminRun,
            !card.isMultiSelect,
            !card.options.contains(where: { $0.verifiesOwner == true || $0.unlocksHost == true || $0.takes != nil }),
            (card.reviewFiles ?? []).isEmpty,
            RequestMediaGallery.contextPictures(card: card.ref, lifeLinks: card.lifeLinks).isEmpty
        else { return .row }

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

    /// Reason shown above a standalone non-draft arrival when independent of the preceding turn.
    public static func standaloneReason(for ask: RequestThreadItem) -> String? {
        guard let card = ask.requestForOwner else { return nil }
        let title = card.title.trimmingCharacters(in: .whitespacesAndNewlines)
        return card.leadContext(beside: title)
    }
}
