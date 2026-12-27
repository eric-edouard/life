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

    @Environment(LifeStore.self) private var life
    @Environment(ThreadRequests.self) private var cards
    @Environment(MessagingStore.self) private var messaging: MessagingStore?
    @Environment(\.isInThread) private var isInThread
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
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

    private var isOnCard: Bool { isInThread && !isOnTheirMatter }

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

        VStack(alignment: .leading, spacing: isOnCard ? 0 : Metrics.Spacing.s) {
            if showsCompactHeader {
                ThreadRequestCompactHeader(
                    ref: ask.ref,
                    face: shownFace,
                    faceSize: faceSize,
                    heading: heading,
                    subtitle: subtitle,
                    verb: isOnTheirMatter ? nil : .review,
                    isPrimaryVerb: isSoloOpen,
                    isExpanded: isExpanded,
                    isToggleDisabled: isExpanded && activity.isBusy,
                    isOnTheirMatter: isOnTheirMatter,
                    isOnCard: isOnCard,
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
                    hidesTitle: showsCompactHeader,
                    requestButtonID: showsCompactHeader ? nil : AID.askRow(ask.ref),
                    onDismiss: showsCompactHeader ? nil : onDismiss
                )
                .padding(.top, showsCompactHeader || !isOnCard ? 0 : Metrics.Spacing.m)
                .padding(isOnCard ? [.horizontal, .bottom] : [], Metrics.Spacing.l)
                .transition(reduceMotion ? .opacity : .opacity.combined(with: .move(edge: .top)))
            }
        }
        .threadRequestCard(isOnCard)
        .motion(Motion.standard, value: isExpanded)
        .onChange(of: plannedMode) { _, newMode in
            rowState.syncLocalPin(plannedMode: newMode, isBusy: activity.isBusy, hasLocalState: isEditing)
        }
        .onChange(of: activity.isBusy || isEditing || rowState.isFullContentExpanded) { _, _ in
            rowState.syncLocalPin(plannedMode: plannedMode, isBusy: activity.isBusy, hasLocalState: isEditing)
        }
        .onChange(of: card.cardVersion) { _, _ in
            rowState.onCardVersionChanged()
        }
        .trackThreadCardVisibility(ask.ref, row: row, isInThread: isInThread, cards: cards)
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
