import LifeThreadState
import LifeUI
import LifeWire
import SwiftUI

/// Compact grouped row for everyday non-draft requests inside `CardList` in the Life thread (D3–D4):
/// stays scannable while collapsed and expands in place into the shared `ThreadActionRequestBody`.
struct GroupedThreadActionRow: View {
    let ask: RequestThreadItem
    let card: RequestForOwner
    let info: ThreadRequestPresentation.InlineAction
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

    private var look: AskLook { AskLook(requestForOwner: card) }
    private var heading: String { look.title(fallback: info.title) }

    private var subtitle: String? {
        if let deadline = card.deadline {
            return "Due \(deadline.relativeDay(now: life.now()))"
        }
        if let question = info.question, !question.isEmpty { return question }
        if let context = info.context, !context.isEmpty { return context }
        return card.shownMatter?.name
    }

    private var face: ItemFace {
        if let face = look.face { return face }
        if let key = [card.icon, card.shownMatter?.icon].compactMap(\.self).first(where: LifeIcon.has) {
            return .icon(key)
        }
        return .mark(.bubble)
    }

    private var hasOnceOnlyOption: Bool {
        card.options.contains { $0.adds == true || $0.outgoing == true }
    }

    private var isActionRunning: Bool { life.state(of: .answer(ref: ask.ref)).isRunning }

    private var showsCompactChrome: Bool { isCompact || latchedCompactExpanded }

    var body: some View {
        if hasOnceOnlyOption {
            ItemRow(ask: ask)
        } else if !showsCompactChrome {
            ThreadActionRequestBody(
                ask: ask,
                card: card,
                info: info,
                requiresExpandGate: requiresExpandGate,
                requestButtonID: AID.askRow(ask.ref),
                onDismiss: onDismiss
            )
            .id(ask.ref)
        } else {
            expandableRow
        }
    }

    private var expandableRow: some View {
        VStack(alignment: .leading, spacing: Metrics.Spacing.s) {
            Button {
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
                        if let subtitle, !subtitle.isEmpty {
                            Text(subtitle)
                                .font(.line)
                                .foregroundStyle(Palette.muted)
                                .accessibleLineLimit(1)
                        }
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
            .disabled(isExpanded && isActionRunning)
            .buttonStyle(SpringPressStyle(pressedScale: 0.97))
            .accessibilityValue(isExpanded ? UICopy.expanded : UICopy.collapsed)
            .accessibilityIdentifier(AID.askRow(ask.ref))
            .contextMenu { menu }

            if isExpanded {
                ThreadActionRequestBody(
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
