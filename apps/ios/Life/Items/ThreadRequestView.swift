import Glance
import LifeMessaging
import LifeThreadState
import LifeUI
import LifeWire
import SwiftUI

extension EnvironmentValues {
    /// Resting unobstructed reading space of the Life thread, shared by standalone runs and grouped `CardList` blocks.
    @Entry var threadRequestSpace: ThreadRequestSpace = .standard
}

extension DynamicTypeSize {
    /// Relative text scale passed into `ThreadRequestSpace` so density adapts naturally to Dynamic Type.
    var threadRequestTextScale: Double {
        switch self {
        case .xSmall, .small: 0.9
        case .medium, .large: 1.0
        case .xLarge: 1.12
        case .xxLarge: 1.24
        case .xxxLarge: 1.36
        case .accessibility1: 1.5
        case .accessibility2: 1.68
        case .accessibility3: 1.85
        case .accessibility4: 2.0
        case .accessibility5: 2.15
        @unknown default: 1.0
        }
    }
}

/// Standalone request arrival in the Life thread (plan 2026-12-24-conversation-requests, D1–D4):
/// independent approaches open with a subtle hairline `From Life` separator and clock time (shared without blanket
/// dismissal across multi-item runs), followed by the existing reason and either the shared inline body or compact
/// expandable row driven by `ThreadRequestVolume`, or `ItemRow` when checks or non-draft surfaces belong on detail.
struct ThreadRequestView: View {
    let ask: RequestThreadItem
    let isIndependent: Bool
    var volume: ThreadRequestVolume.Entry?
    @Environment(LifeStore.self) private var life
    @Environment(ThreadRequests.self) private var cards
    @Environment(MessagingStore.self) private var messaging: MessagingStore?
    @Environment(Toasts.self) private var toasts: Toasts?

    private var liveRef: String { cards.latestRef(from: ask.ref) }
    private var liveAsk: RequestThreadItem { cards.ask(liveRef) ?? ask }
    private var isActionRunning: Bool { life.state(of: .answer(ref: liveAsk.ref)).isRunning }

    private var draftSends: ChatSends? {
        liveAsk.requestForOwner?.chatPage.flatMap { messaging?.sends($0) }
    }

    private var isAnsweringDraft: Bool {
        draftSends?.answeringDrafts.contains(liveAsk.ref) == true
            || (ask.ref != liveAsk.ref && draftSends?.answeringDrafts.contains(ask.ref) == true)
    }

    private var isRedrafting: Bool {
        guard let card = liveAsk.requestForOwner else { return false }
        guard draftSends?.isChangeStopped(of: card.ref, cardVersion: card.cardVersion) != true else { return false }
        let sentChange = draftSends?.revising[card.ref] ?? cards.sentChange(card.ref)
        return card.wroteSince != nil
            || card.change(sent: sentChange)?.state == .redoing
            || draftSends?.redrafting.contains(card.ref) == true
    }

    private var canDismiss: Bool {
        cards.canDismissIndependentAppearance(
            liveAsk,
            isActionRunning: isActionRunning,
            isAnsweringDraft: isAnsweringDraft,
            isRedrafting: isRedrafting
        )
    }

    private var presentation: ThreadRequestPresentation {
        if let volume, volume.ref == liveAsk.ref { return volume.presentation }
        let isDiscarded: Bool =
            liveAsk.requestForOwner.map {
                life.isDraftDiscarded($0.ref, cardVersion: $0.cardVersion, options: $0.options)
            } ?? false
        return ThreadRequestPresentation.evaluate(
            ask: liveAsk,
            latestRef: liveRef,
            isWithdrawn: cards.isWithdrawn(liveRef),
            isQueued: cards.isQueued(liveRef),
            isDiscarded: isDiscarded
        )
    }

    private var effectiveHeader: ThreadRequestVolume.Header {
        guard isIndependent else { return .omitted }
        return volume?.header ?? .individual
    }

    private var effectiveMode: ThreadRequestVolume.Mode {
        if let volume, volume.ref == liveAsk.ref { return volume.mode }
        switch presentation {
        case .inlineDraft(let info): return .expanded(requiresExpandGate: info.needsExpansionBeforeApproval)
        case .inlineAction(let info): return .expanded(requiresExpandGate: info.needsExpansionBeforeApproval)
        case .row: return .row
        }
    }

    /// Individual dismiss handler on the item itself when a multi-item independent run shares a header.
    private var perItemDismiss: (() -> Void)? {
        guard isIndependent, canDismiss, effectiveHeader != .individual else { return nil }
        return { dismissAppearance() }
    }

    var body: some View {
        VStack(alignment: .leading, spacing: Metrics.Spacing.m) {
            switch effectiveHeader {
            case .individual:
                FromLifeSeparator(
                    ref: liveAsk.ref,
                    at: liveAsk.at,
                    label: nil,
                    onDismiss: canDismiss ? { dismissAppearance() } : nil
                )
            case .sharedLead(let label):
                FromLifeSeparator(
                    ref: liveAsk.ref,
                    at: liveAsk.at,
                    label: label,
                    onDismiss: nil
                )
            case .omitted:
                EmptyView()
            }
            contentView
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .id(liveAsk.ref)
    }

    @ViewBuilder private var contentView: some View {
        switch (presentation, effectiveMode) {
        case (.inlineDraft(let info), .expanded(let requiresExpandGate)):
            if let card = liveAsk.requestForOwner {
                GroupedThreadDraftRow(
                    ask: liveAsk,
                    card: card,
                    info: info,
                    isCompact: false,
                    requiresExpandGate: requiresExpandGate,
                    onDismiss: perItemDismiss
                )
            } else {
                rowFallback
            }
        case (.inlineDraft(let info), .compact):
            if let card = liveAsk.requestForOwner {
                GroupedThreadDraftRow(
                    ask: liveAsk,
                    card: card,
                    info: info,
                    isCompact: true,
                    requiresExpandGate: false,
                    onDismiss: perItemDismiss
                )
            } else {
                rowFallback
            }
        case (.inlineAction(let info), .expanded(let requiresExpandGate)):
            if let card = liveAsk.requestForOwner {
                GroupedThreadActionRow(
                    ask: liveAsk,
                    card: card,
                    info: info,
                    isCompact: false,
                    requiresExpandGate: requiresExpandGate,
                    onDismiss: perItemDismiss
                )
            } else {
                rowFallback
            }
        case (.inlineAction(let info), .compact):
            if let card = liveAsk.requestForOwner {
                GroupedThreadActionRow(
                    ask: liveAsk,
                    card: card,
                    info: info,
                    isCompact: true,
                    requiresExpandGate: false,
                    onDismiss: perItemDismiss
                )
            } else {
                rowFallback
            }
        default:
            rowFallback
        }
    }

    @ViewBuilder private var rowFallback: some View {
        if effectiveHeader == .individual, let reason = ThreadRequestPresentation.standaloneReason(for: liveAsk) {
            MarkdownView(text: reason, isAnswer: true)
        }
        if let perItemDismiss {
            HStack(alignment: .center, spacing: Metrics.Spacing.s) {
                ItemRow(ask: liveAsk)
                Button(action: perItemDismiss) {
                    Glyph(.close, size: Metrics.Spacing.content)
                        .foregroundStyle(Palette.muted)
                        .frame(width: Metrics.tapTarget, height: Metrics.tapTarget)
                        .contentShape(.rect)
                }
                .buttonStyle(.plain)
                .padding(.trailing, -Metrics.Spacing.s)
                .accessibilityLabel(PhoneCopy.hideFromThread)
                .accessibilityIdentifier(AID.fromLifeDismiss(liveAsk.ref))
            }
        } else {
            ItemRow(ask: liveAsk)
        }
    }

    private func dismissAppearance() {
        let ref = liveAsk.ref
        let startPairing = cards.pairing
        var didDismiss = false
        Motion.animate(Motion.standard) {
            didDismiss = cards.dismissIndependentAppearance(
                liveAsk,
                isActionRunning: isActionRunning,
                isAnsweringDraft: isAnsweringDraft,
                isRedrafting: isRedrafting
            )
        }
        guard didDismiss else { return }
        let subject = Toast.Subject.notice("dismiss-thread-ask-\(ref)")
        toasts?.post(
            Toast(
                mark: .hidden,
                title: PhoneCopy.hiddenFromThread,
                more: PhoneCopy.hiddenFromThreadDetail,
                action: Toast.Action(label: GlanceCopy.undo) { [cards, toasts] in
                    Motion.animate(Motion.standard) {
                        _ = cards.undoDismissIndependentAppearance(ref, pairing: startPairing)
                    }
                    toasts?.withdraw(subject)
                },
                accessibilityID: AID.fromLifeDismissUndo(ref)
            ),
            about: subject,
            stay: .seconds(DraftTaps.undoSeconds)
        )
    }
}

/// Distinct subtle arrival heading for independent Life approaches: quiet hairlines on either side of **From Life**
/// (plus an optional shared Matter/chat name across related consecutive arrivals) and its clock time, with a quiet
/// dismiss button on solo arrivals to hide that appearance while leaving the work open.
private struct FromLifeSeparator: View {
    let ref: String
    let at: Date?
    let label: String?
    let onDismiss: (() -> Void)?
    @Environment(\.calendar) private var calendar

    private var timeLabel: String? {
        at.map { $0.clock(in: calendar.timeZone) }
    }

    var body: some View {
        HStack(spacing: Metrics.Spacing.s) {
            HStack(spacing: Metrics.Spacing.m) {
                hairline
                HStack(spacing: Metrics.Spacing.xs) {
                    Text(PhoneCopy.fromLife)
                        .font(.metaStrong)
                        .foregroundStyle(Palette.fg.opacity(Metrics.Opacity.notSent))
                    if let label, !label.isEmpty {
                        Text("· \(label)")
                            .font(.meta)
                            .foregroundStyle(Palette.muted)
                            .accessibleLineLimit(1)
                    }
                    if let timeLabel {
                        Text(timeLabel)
                            .font(.monoDetail)
                            .foregroundStyle(Palette.muted)
                    }
                }
                .fixedSize(horizontal: label == nil, vertical: false)
                hairline
            }
            .accessibilityElement(children: .combine)
            .accessibilityAddTraits(.isHeader)
            .accessibilityIdentifier(AID.fromLife(ref))

            if let onDismiss {
                Button(action: onDismiss) {
                    Glyph(.close, size: Metrics.Spacing.content)
                        .foregroundStyle(Palette.muted)
                        .frame(width: Metrics.tapTarget, height: Metrics.tapTarget)
                        .contentShape(.rect)
                }
                .buttonStyle(.plain)
                .padding(.trailing, -Metrics.Spacing.s)
                .accessibilityLabel(PhoneCopy.hideFromThread)
                .accessibilityIdentifier(AID.fromLifeDismiss(ref))
            }
        }
        .padding(.top, Metrics.Spacing.xs)
    }

    private var hairline: some View {
        Palette.line
            .frame(maxWidth: .infinity)
            .frame(height: Metrics.Spacing.hairlineGap)
            .accessibilityHidden(true)
    }
}
