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
    let rowID: UUID
    let requiresExpandGate: Bool
    let isBusy: Bool
    let isEditing: Bool
    @Binding var rowState: ThreadRequestRowState
    var isOnTheirMatter = false
    var hidesTitle = false
    var requestButtonID: String?
    var onDismiss: (() -> Void)?

    @ScaledMetric(relativeTo: .body) private var faceSize: CGFloat = 15
    @Environment(OutsideThreadDoor.self) private var door: OutsideThreadDoor?
    @Environment(MessagingStore.self) private var messaging
    @Environment(ThreadRequests.self) private var cards

    private var showsFullDraft: Bool { !requiresExpandGate }
    /// His own message, on its way or gone, took its place.
    private var replacing: DraftAnswerBar.Aside? { .replacing(card.ref, cards: cards, messaging: messaging) }

    private var shownFace: ItemFace? {
        if let party = card.draftParty { return .party(party) }
        if info.isMail { return .mark(.mail) }
        if let channel = card.draft?.channel { return .network(channel) }
        return isOnTheirMatter ? nil : .mark(.bubble)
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
                if rowState.isFullContentExpanded, !isEditing {
                    Button(PhoneCopy.showLess) {
                        Motion.animate(Motion.standard) {
                            _ = rowState.collapseFullContent(isBusy: isBusy, isEditing: isEditing)
                        }
                    }
                    .font(.line)
                    .foregroundStyle(Palette.muted)
                    .buttonStyle(.plain)
                    .frame(minHeight: Metrics.tapTarget)
                    .heldOutOfSight(isBusy)
                }
            } else {
                clippedPreview
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    @ViewBuilder private var destinationRow: some View {
        if let target = info.chatTarget {
            ViewThatFits(in: .horizontal) {
                HStack(alignment: .center, spacing: Metrics.Spacing.s) {
                    requestButton(allowWrap: false, zoomTag: "req-inline")
                        .fixedSize(horizontal: true, vertical: false)
                    Spacer(minLength: 0)
                    chatButton(target, zoomTag: "chat-inline")
                    if let onDismiss { ThreadRequestDismissButton(ref: ask.ref, action: onDismiss) }
                }
                VStack(alignment: .leading, spacing: Metrics.Spacing.xs) {
                    HStack(alignment: .center, spacing: Metrics.Spacing.s) {
                        requestButton(allowWrap: true, zoomTag: "req-stack")
                        if let onDismiss { ThreadRequestDismissButton(ref: ask.ref, action: onDismiss) }
                    }
                    chatButton(target, zoomTag: "chat-stack")
                }
            }
        } else {
            HStack(alignment: .center, spacing: Metrics.Spacing.s) {
                requestButton(allowWrap: true, zoomTag: "req-solo")
                if let onDismiss { ThreadRequestDismissButton(ref: ask.ref, action: onDismiss) }
            }
        }
    }

    private func requestButton(allowWrap: Bool, zoomTag: String) -> some View {
        let source = zoomID(rowID, zoomTag)
        return Button {
            door?.open(.ask(.ref(ask.ref)), zoom: .from(source))
        } label: {
            HStack(spacing: Metrics.Spacing.s) {
                if !hidesTitle, let face = shownFace {
                    ItemDisc(face: face, bare: faceSize)
                        .frame(width: faceSize + 2)
                }
                VStack(alignment: .leading, spacing: Metrics.Spacing.optical) {
                    if !hidesTitle {
                        Text(info.recipientName)
                            .font(.rowTitle)
                            .foregroundStyle(Palette.fg)
                            .accessibleLineLimit(allowWrap ? 2 : 1)
                            .fixedSize(horizontal: !allowWrap, vertical: allowWrap)
                    }
                    HStack(spacing: Metrics.Spacing.xs) {
                        Text(hidesTitle ? PhoneCopy.viewRequest : "\(info.channelName) · \(PhoneCopy.viewRequest)")
                            .font(.line)
                            .foregroundStyle(Palette.muted)
                            .accessibleLineLimit(1)
                            .fixedSize(horizontal: !allowWrap, vertical: false)
                        Glyph(.open, size: Metrics.Chat.badge)
                            .foregroundStyle(Palette.muted)
                            .accessibilityHidden(true)
                    }
                }
                if allowWrap { Spacer(minLength: 0) }
            }
            .frame(minHeight: Metrics.tapTarget)
            .contentShape(.rect)
        }
        .buttonStyle(.plain)
        .contextMenu { menu }
        .pageZoomSource(source)
        .identified(requestButtonID)
    }

    private func chatButton(_ target: ChatPageTarget, zoomTag: String) -> some View {
        let chatSource = zoomID(rowID, zoomTag)
        return Button {
            door?.open(
                .messaging(
                    .chatPage(ChatPagePresentation(target: target, name: info.recipientName, revealsDraft: true))),
                zoom: .from(chatSource))
        } label: {
            HStack(spacing: Metrics.Spacing.xs) {
                Text(PhoneCopy.seeFullChat)
                    .font(.lineStrong)
                    .accessibleLineLimit(1, accessibility: 1)
                Glyph(.open, size: Metrics.Chat.badge)
                    .accessibilityHidden(true)
            }
            .fixedSize()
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
                let own = DraftAnswerBar.Aside.ownWords(over: card.ref, cards: cards, messaging: messaging)
                // The draft's words keep their room, his own in it.
                Text(info.collapsedPreview)
                    .lineLimit(3)
                    .fixedSize(horizontal: false, vertical: true)
                    .opacity(own == nil ? 1 : 0)
                    .accessibilityHidden(own != nil)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .overlay(alignment: .topLeading) {
                        if let own {
                            Text(own.words.joined(separator: "\n"))
                                .opacity(own.isGoing ? Metrics.Opacity.pending : 1)
                                .transition(.opacity)
                        }
                    }
                    .font(.body15)
                    .foregroundStyle(Palette.fg)
            }
            Button {
                Motion.animate(Motion.standard) { rowState.expandFullContent() }
            } label: {
                TintPill(title: PhoneCopy.showFullDraft)
            }
            .buttonStyle(.plain)
            .frame(minHeight: Metrics.tapTarget)
            .accessibilityIdentifier(AID.draftExpand(ask.ref))
            .heldOutOfSight(replacing != nil)
            .frame(maxWidth: .infinity, alignment: .leading)
            .overlay(alignment: .leading) {
                DraftAnswerBar.AsideLine(aside: replacing, ref: ask.ref, alignment: .leading)
            }
        }
        .motion(Motion.standard, value: replacing)
    }

    private var menu: some View {
        RequestRowMenu(ask: ask, copyTitle: info.title.isEmpty ? info.recipientName : info.title)
    }
}
