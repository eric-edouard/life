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
    var onDismiss: (() -> Void)?

    @Environment(LifeStore.self) private var life
    @Environment(ThreadRequests.self) private var cards
    @Environment(MessagingStore.self) private var messaging: MessagingStore?
    @Environment(\.isInThread) private var isInThread
    @ScaledMetric(relativeTo: .body) private var faceSize: CGFloat = 15
    @State private var row = UUID()
    @State private var rowState = ThreadRequestRowState()

    private var heading: String {
        info.title.isEmpty ? info.recipientName : info.title
    }

    private var subtitle: String {
        let base: String =
            if let reason = info.reason, !reason.isEmpty {
                "\(info.channelName) · \(reason)"
            } else {
                "\(info.recipientName) · \(info.channelName)"
            }
        if !isOnTheirMatter, let deadline = card.deadline {
            return "Due \(deadline.relativeDay(now: life.now())) · \(base)"
        }
        return base
    }

    private var shownFace: ItemFace? {
        if info.isMail { return .mark(.mail) }
        if let channel = card.draft?.channel { return .network(channel) }
        return isOnTheirMatter ? nil : .mark(.bubble)
    }

    var body: some View {
        let activity = ThreadRequestRowActivity(
            ask: ask, liveAsk: ask, cards: cards, life: life, messaging: messaging)
        let isEditing = cards.isEditingDraft(card.ref)
        let isExpanded = rowState.isExpanded(
            plannedMode: plannedMode, isBusy: activity.isBusy, hasLocalState: isEditing)
        let showsCompactHeader = rowState.showsCompactHeader(
            plannedMode: plannedMode, isBusy: activity.isBusy, hasLocalState: isEditing)
        let requiresExpandGate = rowState.requiresExpandGate(
            plannedMode: plannedMode, defaultGate: info.needsExpansionBeforeApproval)

        VStack(alignment: .leading, spacing: Metrics.Spacing.s) {
            if showsCompactHeader {
                ThreadRequestCompactHeader(
                    ref: ask.ref,
                    face: shownFace,
                    faceSize: faceSize,
                    heading: heading,
                    subtitle: subtitle,
                    isExpanded: isExpanded,
                    isToggleDisabled: isExpanded && activity.isBusy,
                    isOnTheirMatter: isOnTheirMatter,
                    onToggle: {
                        if isExpanded, !activity.isBusy, isEditing {
                            cards.setAsideDraftEdit(card.ref)
                        }
                        Motion.animate(Motion.standard) {
                            _ = rowState.toggleCompact(
                                plannedMode: plannedMode, isBusy: activity.isBusy, hasLocalState: isEditing)
                        }
                    },
                    onDismiss: onDismiss,
                    menu: { menu }
                )
            }

            if isExpanded {
                ThreadDraftRequestBody(
                    ask: ask,
                    card: card,
                    info: info,
                    rowID: row,
                    requiresExpandGate: requiresExpandGate,
                    isBusy: activity.isBusy,
                    isEditing: isEditing,
                    rowState: $rowState,
                    isOnTheirMatter: isOnTheirMatter,
                    hidesTitle: showsCompactHeader && isOnTheirMatter,
                    requestButtonID: showsCompactHeader ? nil : AID.askRow(ask.ref),
                    onDismiss: showsCompactHeader ? nil : onDismiss
                )
                .padding(.top, showsCompactHeader ? Metrics.Spacing.xs : Metrics.Spacing.zero)
            }
        }
        .onChange(of: plannedMode) { _, newMode in
            rowState.syncLocalPin(plannedMode: newMode, isBusy: activity.isBusy, hasLocalState: isEditing)
        }
        .onChange(of: activity.isBusy || isEditing || rowState.isFullContentExpanded) { _, _ in
            rowState.syncLocalPin(plannedMode: plannedMode, isBusy: activity.isBusy, hasLocalState: isEditing)
        }
        .onChange(of: card.cardVersion) { _, _ in
            rowState.onCardVersionChanged()
        }
        .onScrollVisibilityChange(threshold: 0.5) { if isInThread { cards.show(ask.ref, row: row, isShown: $0) } }
        .onDisappear { if isInThread { cards.show(ask.ref, row: row, isShown: false) } }
        .id(ask.ref)
    }

    @ViewBuilder private var menu: some View {
        if let onDismiss {
            Button(PhoneCopy.hideFromThread, action: onDismiss)
        }
        if let laterEffect = ask.rowLongPressLaterEffect(isQueued: cards.isQueued(ask.ref), now: life.now()) {
            Button {
                let target = life.pairedLife
                Task { await life.later(ask.ref, for: target) }
            } label: {
                Text(UICopy.later)
                Text(laterEffect)
            }
        }
        Button(PhoneCopy.copyTitle) {
            UIPasteboard.general.string = heading
        }
    }
}
