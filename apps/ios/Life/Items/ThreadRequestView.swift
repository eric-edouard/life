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

/// Single row-local check for in-flight work on a thread request (answer run, MessagingStore draft send/revise/redraft
/// honoring Stop, queued flush, hand-back commit, or edit save), shared across collapse, Show less, dismiss, and local pin.
@MainActor
struct ThreadRequestRowActivity {
    let isActionRunning: Bool
    let isAnsweringDraft: Bool
    let isRedrafting: Bool
    let isBusy: Bool

    init(
        ask: RequestThreadItem,
        liveAsk: RequestThreadItem? = nil,
        cards: ThreadRequests,
        life: LifeStore,
        messaging: MessagingStore?
    ) {
        let live = liveAsk ?? cards.ask(cards.latestRef(from: ask.ref)) ?? ask
        let hasOther = ask.ref != live.ref
        let isActionRunning =
            life.state(of: .answer(ref: live.ref)).isRunning
            || (hasOther && life.state(of: .answer(ref: ask.ref)).isRunning)
        let card = live.requestForOwner
        let draftSends = card?.chatPage.flatMap { messaging?.sends($0) }
        let chatActivity = card.flatMap {
            draftSends?.draftActivity(
                for: $0,
                originalRef: hasOther ? ask.ref : nil,
                fallbackSentChange: cards.sentChange($0.ref)
            )
        }
        let isAnsweringDraft = (chatActivity?.isAnswering ?? false) || (chatActivity?.isRevising ?? false)
        let isRedrafting: Bool =
            if let chatActivity {
                chatActivity.isRedrafting
            } else if let card {
                card.change(sent: cards.sentChange(card.ref))?.state == .redoing
            } else {
                false
            }

        self.isActionRunning = isActionRunning
        self.isAnsweringDraft = isAnsweringDraft
        self.isRedrafting = isRedrafting
        self.isBusy = !cards.canDismissIndependentAppearance(
            ask,
            isActionRunning: isActionRunning,
            isAnsweringDraft: isAnsweringDraft,
            isRedrafting: isRedrafting
        )
    }
}

extension View {
    /// A request in the thread or on its matter as its `state` changes: the card fades out, then its settled row fades in
    /// where it stood, and the room follows in one glide. Without that a thread resting on its foot jumps by the height
    /// the card gave up (`glidesToItsHeight`).
    func settlesInPlace(_ state: some Equatable) -> some View {
        frame(maxWidth: .infinity, alignment: .leading)
            .motion(Motion.standard, value: state)
            .glidesToItsHeight()
    }
}

/// Quiet per-item dismiss button shared across solo headers, expanded bodies, compact rows, and row fallbacks.
struct ThreadRequestDismissButton: View {
    let ref: String
    let action: () -> Void

    var body: some View {
        Button(action: action) {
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

/// Action verb pill drawn inside a collapsed or non-inline thread request row (`Start`, `Choose`, `Review`, `Answer`,
/// `Check`). Cream (`Palette.fg`) when it is the turn's only open request, quiet (`Palette.tint`) otherwise.
/// Drawn as pure label content inside the row's single button so VoiceOver reads title, detail, then verb as one target.
struct ThreadRequestVerbPill: View {
    let verb: ThreadRequestPresentation.Verb
    var isPrimary = false

    private static let minWidth: CGFloat = 64
    private static let minHeight: CGFloat = 32

    var body: some View {
        Text(verb.rawValue)
            .font(.lineStrong)
            .foregroundStyle(isPrimary ? Palette.on : Palette.fg)
            .fixedSize()
            .padding(.horizontal, 14)
            .frame(minWidth: Self.minWidth, minHeight: Self.minHeight)
            .background(Capsule().fill(isPrimary ? Palette.fg : Palette.tint))
    }
}

extension View {
    /// The quiet card a request sits on in the Life chat, folded or open (the owner, 27 Dec 2026), so what can be opened
    /// reads as one thing. Off (`isOn` false) on a matter's page, whose rows stand on the page itself.
    @ViewBuilder func threadRequestCard(_ isOn: Bool) -> some View {
        if isOn {
            frame(maxWidth: .infinity, alignment: .leading).card(Palette.tile)
        } else {
            self
        }
    }
}

/// Shared collapsible header row for compact inline drafts and actions, with optional visible per-item dismiss.
/// Uses a cream (`Palette.fg`) title and a trailing verb pill that cross-fades smoothly into the fold mark when open.
struct ThreadRequestCompactHeader<MenuContent: View>: View {
    let ref: String
    let face: ItemFace?
    let faceSize: CGFloat
    let heading: String
    let subtitle: String?
    /// The subtitle says what went wrong.
    var isSubtitleTrouble = false
    /// Said in the second line's room, with nothing left to review.
    var replacing: DraftAnswerBar.Aside?
    var verb: ThreadRequestPresentation.Verb?
    var isPrimaryVerb = false
    let isExpanded: Bool
    let isToggleDisabled: Bool
    var isOnTheirMatter = false
    /// On its card in the chat: the card's room around the row is part of what he taps.
    var isOnCard = false
    let onToggle: () -> Void
    let onDismiss: (() -> Void)?
    @ViewBuilder let menu: () -> MenuContent
    @Environment(\.dynamicTypeSize) private var dynamicTypeSize
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    var body: some View {
        HStack(alignment: .center, spacing: Metrics.Spacing.s) {
            Button(action: onToggle) {
                HStack(alignment: .center, spacing: Metrics.Spacing.s) {
                    if let face {
                        ItemDisc(face: face, bare: faceSize)
                            .frame(width: faceSize + 2)
                    }
                    VStack(alignment: .leading, spacing: Metrics.Spacing.optical) {
                        Text(heading)
                            .font(.rowTitle)
                            .foregroundStyle(Palette.fg)
                            .accessibleLineLimit(2)
                            .fixedSize(horizontal: false, vertical: true)
                        if let subtitle, !subtitle.isEmpty {
                            Text(subtitle)
                                .font(.line)
                                .foregroundStyle(isSubtitleTrouble ? Palette.flag : Palette.muted)
                                .accessibleLineLimit(2)
                                .fixedSize(horizontal: false, vertical: true)
                                .opacity(replacing == nil ? 1 : 0).accessibilityHidden(replacing != nil)
                                .frame(maxWidth: .infinity, alignment: .leading)
                                .overlay(alignment: .topLeading) {
                                    DraftAnswerBar.AsideLine(
                                        aside: replacing, ref: ref, alignment: .topLeading, isInRow: true)
                                }
                        }
                        if dynamicTypeSize.isAccessibilitySize, let verb, !isExpanded {
                            ThreadRequestVerbPill(verb: verb, isPrimary: isPrimaryVerb)
                                .padding(.top, Metrics.Spacing.xs)
                                .heldOutOfSight(replacing != nil)
                        }
                    }
                    .frame(maxWidth: .infinity, alignment: .leading)
                    trailingAffordance
                }
                .padding(.vertical, isOnCard ? Metrics.Spacing.content : Metrics.Spacing.xs)
                .padding(.leading, isOnCard ? Metrics.Spacing.l : 0)
                .padding(.trailing, isOnCard && onDismiss == nil ? Metrics.Spacing.l : 0)
                .frame(minHeight: Metrics.tapTarget)
                .contentShape(.rect)
            }
            .disabled(isToggleDisabled)
            .buttonStyle(SpringPressStyle(pressedScale: 0.97))
            .accessibilityValue(isExpanded ? UICopy.expanded : UICopy.collapsed)
            .accessibilityIdentifier(AID.askRow(ref))
            .contextMenu { menu() }

            if let onDismiss {
                ThreadRequestDismissButton(ref: ref, action: onDismiss)
                    .padding(.trailing, isOnCard ? Metrics.Spacing.s : 0)
            }
        }
    }

    /// Trailing verb pill when collapsed, cross-fading smoothly into the fold chevron when open (no layout blink).
    private var trailingAffordance: some View {
        ZStack(alignment: .trailing) {
            if let verb, !dynamicTypeSize.isAccessibilitySize {
                ThreadRequestVerbPill(verb: verb, isPrimary: isPrimaryVerb)
                    .opacity(isExpanded || replacing != nil ? 0 : 1)
                    .scaleEffect(isExpanded && !reduceMotion ? 0.9 : 1)
                    .accessibilityHidden(isExpanded || replacing != nil)
            }
            Glyph(.fold, size: 16)
                .foregroundStyle(Palette.muted)
                .rotationEffect(.degrees(isExpanded ? 0 : 180))
                .opacity(verb == nil || dynamicTypeSize.isAccessibilitySize || isExpanded ? 1 : 0)
                .accessibilityHidden(true)
        }
        .motion(Motion.standard, value: isExpanded)
        .motion(Motion.standard, value: replacing)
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

    var body: some View {
        let canDismiss: Bool =
            if isIndependent {
                !ThreadRequestRowActivity(
                    ask: ask, liveAsk: liveAsk, cards: cards, life: life, messaging: messaging
                ).isBusy
            } else {
                false
            }
        let perItemDismiss: (() -> Void)? =
            isIndependent && canDismiss && effectiveHeader != .individual ? { dismissAppearance() } : nil

        VStack(alignment: .leading, spacing: Metrics.Spacing.m) {
            if liveAsk.isAnswerable {
                switch effectiveHeader {
                case .individual:
                    FromLifeSeparator(
                        ref: liveAsk.ref,
                        at: liveAsk.at,
                        label: nil,
                        canDismiss: canDismiss,
                        onDismiss: { dismissAppearance() }
                    )
                    .appears(Motion.fade)
                case .sharedLead(let label):
                    FromLifeSeparator(
                        ref: liveAsk.ref,
                        at: liveAsk.at,
                        label: label,
                        onDismiss: nil
                    )
                    .appears(Motion.fade)
                case .omitted:
                    EmptyView()
                }
            }
            contentView(perItemDismiss: perItemDismiss)
        }
        .settlesInPlace(liveAsk.state)
        .stands(as: "request: \(ask.ref)")
        .id(liveAsk.ref)
    }

    private var isSoloOpen: Bool {
        volume?.isSoloOpen ?? liveAsk.isAnswerable
    }

    @ViewBuilder private func contentView(perItemDismiss: (() -> Void)?) -> some View {
        switch presentation {
        case .inlineDraft(let info):
            if let card = liveAsk.requestForOwner {
                GroupedThreadDraftRow(
                    ask: liveAsk,
                    card: card,
                    info: info,
                    plannedMode: effectiveMode,
                    isSoloOpen: isSoloOpen,
                    onDismiss: perItemDismiss
                )
                .appears(Motion.replaces, reduced: Motion.replaces)
            } else {
                rowFallback(perItemDismiss: perItemDismiss)
            }
        case .inlineAction(let info):
            if let card = liveAsk.requestForOwner {
                GroupedThreadActionRow(
                    ask: liveAsk,
                    card: card,
                    info: info,
                    plannedMode: effectiveMode,
                    isSoloOpen: isSoloOpen,
                    onDismiss: perItemDismiss
                )
                .appears(Motion.replaces, reduced: Motion.replaces)
            } else {
                rowFallback(perItemDismiss: perItemDismiss)
            }
        case .row:
            rowFallback(perItemDismiss: perItemDismiss).appears(Motion.replaces, reduced: Motion.replaces)
        }
    }

    @ViewBuilder private func rowFallback(perItemDismiss: (() -> Void)?) -> some View {
        if liveAsk.isAnswerable, effectiveHeader == .individual,
            let reason = ThreadRequestPresentation.standaloneReason(for: liveAsk)
        {
            MarkdownView(text: reason, isAnswer: true)
        }
        ItemRow(
            ask: liveAsk, isSoloOpen: isSoloOpen, onDismiss: liveAsk.isAnswerable ? perItemDismiss : nil)
    }

    private func dismissAppearance() {
        let activity = ThreadRequestRowActivity(
            ask: ask, liveAsk: liveAsk, cards: cards, life: life, messaging: messaging)
        let ref = liveAsk.ref
        let startPairing = cards.pairing
        var didDismiss = false
        Motion.animate(Motion.standard) {
            didDismiss = cards.dismissIndependentAppearance(
                liveAsk,
                isActionRunning: activity.isActionRunning,
                isAnsweringDraft: activity.isAnsweringDraft,
                isRedrafting: activity.isRedrafting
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
    /// Off while his answer is on its way; the button's room stays, so the line never shifts.
    var canDismiss = true
    let onDismiss: (() -> Void)?
    @Environment(\.calendar) private var calendar

    private var timeLabel: String? {
        at.map { $0.clock(in: calendar.timeZone) }
    }

    private var trimmedLabel: String? {
        guard let label = label?.trimmingCharacters(in: .whitespacesAndNewlines), !label.isEmpty else { return nil }
        return label
    }

    var body: some View {
        HStack(alignment: .center, spacing: Metrics.Spacing.s) {
            ViewThatFits(in: .horizontal) {
                singleLineHeader
                if let trimmedLabel {
                    twoLineLabeledHeader(trimmedLabel)
                }
                stackedHeader
            }
            .frame(maxWidth: .infinity)
            .accessibilityElement(children: .combine)
            .accessibilityAddTraits(.isHeader)
            .accessibilityIdentifier(AID.fromLife(ref))

            if let onDismiss {
                ThreadRequestDismissButton(ref: ref, action: onDismiss).heldOutOfSight(!canDismiss)
            }
        }
        .padding(.top, Metrics.Spacing.xs)
    }

    private var singleLineHeader: some View {
        HStack(spacing: Metrics.Spacing.m) {
            hairline.frame(minWidth: Metrics.Spacing.s)
            HStack(spacing: Metrics.Spacing.xs) {
                fromLifeText.accessibleLineLimit(1, accessibility: 1).fixedSize()
                if let trimmedLabel {
                    Text("· \(trimmedLabel)")
                        .font(.meta)
                        .foregroundStyle(Palette.muted)
                        .accessibleLineLimit(1, accessibility: 1)
                        .fixedSize()
                }
                if let timeLabel {
                    timeText(timeLabel).accessibleLineLimit(1, accessibility: 1).fixedSize()
                }
            }
            hairline.frame(minWidth: Metrics.Spacing.s)
        }
    }

    private func twoLineLabeledHeader(_ label: String) -> some View {
        VStack(spacing: Metrics.Spacing.optical) {
            HStack(spacing: Metrics.Spacing.m) {
                hairline.frame(minWidth: Metrics.Spacing.s)
                HStack(spacing: Metrics.Spacing.xs) {
                    fromLifeText.accessibleLineLimit(1, accessibility: 1).fixedSize()
                    if let timeLabel {
                        timeText(timeLabel).accessibleLineLimit(1, accessibility: 1).fixedSize()
                    }
                }
                hairline.frame(minWidth: Metrics.Spacing.s)
            }
            Text(label)
                .font(.meta)
                .foregroundStyle(Palette.muted)
                .multilineTextAlignment(.center)
                .accessibleLineLimit(2)
                .fixedSize(horizontal: false, vertical: true)
        }
    }

    private var stackedHeader: some View {
        VStack(alignment: .leading, spacing: Metrics.Spacing.optical) {
            fromLifeText
                .fixedSize(horizontal: false, vertical: true)
            if let timeLabel {
                timeText(timeLabel)
                    .fixedSize(horizontal: false, vertical: true)
            }
            if let trimmedLabel {
                Text(trimmedLabel)
                    .font(.meta)
                    .foregroundStyle(Palette.muted)
                    .accessibleLineLimit(2)
                    .fixedSize(horizontal: false, vertical: true)
            }
            hairline
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    private var fromLifeText: some View {
        Text(PhoneCopy.fromLife)
            .font(.metaStrong)
            .foregroundStyle(Palette.fg.opacity(Metrics.Opacity.notSent))
    }

    private func timeText(_ value: String) -> some View {
        Text(value)
            .font(.monoDetail)
            .foregroundStyle(Palette.muted)
    }

    private var hairline: some View {
        Palette.line
            .frame(maxWidth: .infinity)
            .frame(height: Metrics.Spacing.hairlineGap)
            .accessibilityHidden(true)
    }
}
