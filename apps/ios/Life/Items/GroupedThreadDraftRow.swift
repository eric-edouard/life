import LifeMessaging
import LifeThreadState
import LifeUI
import LifeWire
import SwiftUI

/// Inline or compact expandable row for thread drafts (standalone or inside `CardList`), keeping one stable
/// structural slot across density changes so active edits, full-draft expansions, and manual overrides survive.
struct GroupedThreadDraftRow: View {
    let ask: RequestThreadItem
    let card: RequestForOwner
    let info: ThreadRequestPresentation.InlineDraft
    var plannedMode: ThreadRequestVolume.Mode = .compact
    var isOnTheirMatter = false
    var isSoloOpen = false
    var onDismiss: (() -> Void)?

    @Environment(LifeReachability.self) private var reachability
    @Environment(ThreadRequests.self) private var cards
    @Environment(MessagingStore.self) private var messaging: MessagingStore?

    private var heading: String {
        info.title.isEmpty ? info.recipientName : info.title
    }

    private var subtitle: String {
        // What went wrong comes before when it is due.
        if let notSent = card.notSent { return notSent.line }
        let base: String =
            if let reason = info.reason, !reason.isEmpty {
                "\(info.channelName) · \(reason)"
            } else {
                "\(info.recipientName) · \(info.channelName)"
            }
        if !isOnTheirMatter, let deadline = card.deadline {
            return "Due \(deadline.relativeDay(now: reachability.now())) · \(base)"
        }
        return base
    }

    private var shownFace: ItemFace? {
        if info.isMail { return .mark(.mail) }
        if let channel = card.draft?.channel { return .network(channel) }
        return isOnTheirMatter ? nil : .mark(.bubble)
    }

    var body: some View {
        let isEditing = cards.isEditingDraft(card.ref)
        GroupedThreadRowShell(
            ask: ask,
            card: card,
            plannedMode: plannedMode,
            defaultExpandGate: info.needsExpansionBeforeApproval,
            isOnTheirMatter: isOnTheirMatter,
            isSoloOpen: isSoloOpen,
            face: shownFace,
            heading: heading,
            subtitle: subtitle,
            isSubtitleTrouble: card.notSent != nil,
            verb: isOnTheirMatter ? nil : .review,
            hasLocalState: isEditing,
            messaging: messaging,
            onDismiss: onDismiss,
            onBeforeToggle: { isExpanded, isBusy in
                if isExpanded, !isBusy, isEditing {
                    cards.setAsideDraftEdit(card.ref)
                }
            },
            expandedBody: { context in
                ThreadDraftRequestBody(
                    ask: ask,
                    card: card,
                    info: info,
                    rowID: context.rowID,
                    requiresExpandGate: context.requiresExpandGate,
                    isBusy: context.isBusy,
                    isEditing: isEditing,
                    rowState: context.rowState,
                    isOnTheirMatter: isOnTheirMatter,
                    hidesTitle: context.showsCompactHeader,
                    requestButtonID: context.showsCompactHeader ? nil : AID.askRow(ask.ref),
                    onDismiss: context.showsCompactHeader ? nil : onDismiss
                )
            }
        )
    }
}
