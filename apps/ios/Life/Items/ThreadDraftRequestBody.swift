import LifeMessaging
import LifeThreadState
import LifeUI
import LifeWire
import SwiftUI

/// Shared inline actionable draft body reused by standalone `ThreadRequestView` and grouped expansion in `CardList`.
/// Renders the existing reason, destination row with optional Request and Chat jumps, and the single shared `DraftCard`
/// (gated behind in-place expansion for long standalone drafts so clipped words can never be sent).
struct ThreadDraftRequestBody: View {
    let ask: RequestThreadItem
    let card: RequestForOwner
    let info: ThreadRequestPresentation.InlineDraft
    let requiresExpandGate: Bool
    var requestButtonID: String?
    var onDismiss: (() -> Void)?

    @Environment(LifeStore.self) private var life
    @Environment(ThreadRequests.self) private var cards
    @Environment(OutsideThreadDoor.self) private var door: OutsideThreadDoor?
    @Environment(\.isInThread) private var isInThread
    @Environment(\.dynamicTypeSize) private var dynamicTypeSize
    @State private var row = UUID()
    @State private var isExpanded = false

    private var showsFullDraft: Bool { !requiresExpandGate || isExpanded }

    private var isEditingOrRunning: Bool {
        cards.isEditingDraft(card.ref) || life.state(of: .answer(ref: card.ref)).isRunning
    }

    private var face: ItemFace {
        if let party = card.draftParty { return .party(party) }
        if info.isMail { return .mark(.mail) }
        if let channel = card.draft?.channel { return .network(channel) }
        return .mark(.bubble)
    }

    var body: some View {
        VStack(alignment: .leading, spacing: Metrics.Spacing.m) {
            if let reason = info.reason {
                MarkdownView(text: reason, isAnswer: true)
            }
            destinationRow
            if showsFullDraft {
                DraftCard(
                    requestForOwner: card,
                    context: .matter,
                    isAnswerable: ask.isAnswerable,
                    isSent: ask.closed?.sent != nil
                )
                .id(ask.ref)
                if requiresExpandGate, !isEditingOrRunning {
                    Button(PhoneCopy.showLess) {
                        Motion.animate(Motion.standard) { isExpanded = false }
                    }
                    .font(.line)
                    .foregroundStyle(Palette.muted)
                    .buttonStyle(.plain)
                    .frame(minHeight: Metrics.tapTarget)
                }
            } else {
                clippedPreview
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .onScrollVisibilityChange(threshold: 0.5) { if isInThread { cards.show(ask.ref, row: row, isShown: $0) } }
        .onDisappear { if isInThread { cards.show(ask.ref, row: row, isShown: false) } }
    }

    @ViewBuilder private var destinationRow: some View {
        if dynamicTypeSize.isAccessibilitySize {
            VStack(alignment: .leading, spacing: Metrics.Spacing.xs) {
                HStack(alignment: .center, spacing: Metrics.Spacing.s) {
                    requestButton
                    if let onDismiss { dismissButton(onDismiss) }
                }
                if let target = info.chatTarget { chatButton(target) }
            }
        } else {
            HStack(alignment: .center, spacing: Metrics.Spacing.s) {
                requestButton
                if let target = info.chatTarget { chatButton(target) }
                if let onDismiss { dismissButton(onDismiss) }
            }
        }
    }

    private func dismissButton(_ action: @escaping () -> Void) -> some View {
        Button(action: action) {
            Glyph(.close, size: Metrics.Spacing.content)
                .foregroundStyle(Palette.muted)
                .frame(width: Metrics.tapTarget, height: Metrics.tapTarget)
                .contentShape(.rect)
        }
        .buttonStyle(.plain)
        .padding(.trailing, -Metrics.Spacing.s)
        .accessibilityLabel(PhoneCopy.hideFromThread)
        .accessibilityIdentifier(AID.fromLifeDismiss(ask.ref))
    }

    private var requestButton: some View {
        Button {
            door?.open(.ask(.ref(ask.ref)), zoom: .from(zoomID(row)))
        } label: {
            HStack(spacing: Metrics.Spacing.m) {
                ItemDisc(face: face)
                VStack(alignment: .leading, spacing: Metrics.Spacing.optical) {
                    Text(info.recipientName)
                        .font(.rowTitle)
                        .foregroundStyle(Palette.fg)
                        .accessibleLineLimit(1)
                    HStack(spacing: Metrics.Spacing.xs) {
                        Text("\(info.channelName) · \(PhoneCopy.viewRequest)")
                            .font(.line)
                            .foregroundStyle(Palette.muted)
                            .accessibleLineLimit(1)
                        Glyph(.open, size: Metrics.Chat.badge)
                            .foregroundStyle(Palette.muted)
                            .accessibilityHidden(true)
                    }
                }
                Spacer(minLength: 0)
            }
            .frame(minHeight: Metrics.tapTarget)
            .contentShape(.rect)
        }
        .buttonStyle(.plain)
        .contextMenu { menu }
        .pageZoomSource(zoomID(row))
        .identified(requestButtonID)
    }

    private func chatButton(_ target: ChatPageTarget) -> some View {
        let chatSource = zoomID(row, "chat")
        return Button {
            door?.open(
                .chatPage(ChatPagePresentation(target: target, name: info.recipientName, revealsDraft: true)),
                zoom: .from(chatSource))
        } label: {
            HStack(spacing: Metrics.Spacing.xs) {
                Text(PhoneCopy.seeFullChat)
                    .font(.lineStrong)
                Glyph(.open, size: Metrics.Chat.badge)
                    .accessibilityHidden(true)
            }
            .foregroundStyle(Palette.ai)
            .frame(minHeight: Metrics.tapTarget)
            .contentShape(.rect)
        }
        .buttonStyle(.plain)
        .pageZoomSource(chatSource)
        .accessibilityIdentifier(AID.draftChat(ask.ref))
    }

    private var clippedPreview: some View {
        VStack(alignment: .leading, spacing: Metrics.Spacing.s) {
            if !info.collapsedPreview.isEmpty {
                Text(info.collapsedPreview)
                    .font(.body15)
                    .foregroundStyle(Palette.fg)
                    .lineLimit(3)
                    .fixedSize(horizontal: false, vertical: true)
                    .padding(Metrics.Spacing.m)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .card(Palette.wash)
            }
            Button {
                Motion.animate(Motion.standard) { isExpanded = true }
            } label: {
                TintPill(title: PhoneCopy.showFullDraft)
            }
            .buttonStyle(.plain)
            .frame(minHeight: Metrics.tapTarget)
            .accessibilityIdentifier(AID.draftExpand(ask.ref))
        }
    }

    @ViewBuilder private var menu: some View {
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
            UIPasteboard.general.string = info.title.isEmpty ? info.recipientName : info.title
        }
    }
}
