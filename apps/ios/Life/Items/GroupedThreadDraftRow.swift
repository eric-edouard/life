import LifeThreadState
import LifeUI
import LifeWire
import SwiftUI

/// Compact grouped row for `CardList` inside the Life thread (D4): stays scannable while collapsed and expands in
/// place into the exact same shared `ThreadDraftRequestBody` + `DraftCard` with no detour.
struct GroupedThreadDraftRow: View {
    let ask: RequestThreadItem
    let card: RequestForOwner
    let info: ThreadRequestPresentation.InlineDraft
    var isCompact = true
    var requiresExpandGate = false
    var onDismiss: (() -> Void)?

    @Environment(LifeStore.self) private var life
    @Environment(ThreadRequests.self) private var cards
    @Environment(\.isInThread) private var isInThread
    @ScaledMetric(relativeTo: .body) private var faceSize: CGFloat = 15
    @State private var row = UUID()
    @State private var isExpanded = false
    @State private var latchedCompactExpanded = false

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
        if let deadline = card.deadline {
            return "Due \(deadline.relativeDay(now: life.now())) · \(base)"
        }
        return base
    }

    private var face: ItemFace {
        if info.isMail { return .mark(.mail) }
        if let channel = card.draft?.channel { return .network(channel) }
        return .mark(.bubble)
    }

    private var isActionRunning: Bool { life.state(of: .answer(ref: ask.ref)).isRunning }

    private var showsCompactChrome: Bool { isCompact || latchedCompactExpanded }

    var body: some View {
        if !showsCompactChrome {
            ThreadDraftRequestBody(
                ask: ask,
                card: card,
                info: info,
                requiresExpandGate: requiresExpandGate,
                requestButtonID: AID.askRow(ask.ref),
                onDismiss: onDismiss
            )
            .id(ask.ref)
        } else {
            compactRow
        }
    }

    private var compactRow: some View {
        VStack(alignment: .leading, spacing: Metrics.Spacing.s) {
            Button {
                if isExpanded, cards.isEditingDraft(card.ref) {
                    cards.setAsideDraftEdit(card.ref)
                }
                Motion.animate(Motion.standard) {
                    isExpanded.toggle()
                    latchedCompactExpanded = isExpanded
                }
            } label: {
                HStack(alignment: .center, spacing: Metrics.Spacing.s) {
                    ItemDisc(face: face, bare: faceSize)
                        .frame(width: faceSize + 2)
                    VStack(alignment: .leading, spacing: Metrics.Spacing.optical) {
                        Text(heading)
                            .font(.threadBody)
                            .foregroundStyle(Palette.ai)
                            .accessibleLineLimit(2)
                            .fixedSize(horizontal: false, vertical: true)
                        Text(subtitle)
                            .font(.line)
                            .foregroundStyle(Palette.muted)
                            .accessibleLineLimit(1)
                    }
                    .frame(maxWidth: .infinity, alignment: .leading)
                    Glyph(.fold, size: 16)
                        .foregroundStyle(Palette.muted)
                        .rotationEffect(.degrees(isExpanded ? 0 : 180))
                        .accessibilityHidden(true)
                }
                .padding(.vertical, Metrics.Spacing.xs)
                .frame(minHeight: Metrics.tapTarget)
                .contentShape(.rect)
            }
            .disabled(isExpanded && !cards.canDismissIndependentAppearance(ask, isActionRunning: isActionRunning))
            .buttonStyle(SpringPressStyle(pressedScale: 0.97))
            .accessibilityValue(isExpanded ? UICopy.expanded : UICopy.collapsed)
            .accessibilityIdentifier(AID.askRow(ask.ref))
            .contextMenu { menu }

            if isExpanded {
                ThreadDraftRequestBody(
                    ask: ask,
                    card: card,
                    info: info,
                    requiresExpandGate: false,
                    requestButtonID: nil,
                    onDismiss: onDismiss
                )
                .padding(.top, Metrics.Spacing.xs)
                .appears(Motion.fade)
            }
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
