import Glance
import LifeMessaging
import LifeThreadState
import LifeUI
import LifeWire
import SwiftUI

/// Standalone request arrival in the Life thread (plan 2026-12-24-conversation-requests, D1–D3):
/// independent approaches open with a subtle hairline `From Life` separator and clock time, followed by the existing
/// reason and either the shared `DraftCard` (with optional Request and Chat links and long-draft expansion safeguard)
/// or `ItemRow` when checks or non-draft surfaces belong on the full request screen.
struct ThreadRequestView: View {
    let ask: RequestThreadItem
    let isIndependent: Bool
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

    var body: some View {
        VStack(alignment: .leading, spacing: Metrics.Spacing.m) {
            if isIndependent {
                FromLifeSeparator(
                    ref: liveAsk.ref,
                    at: liveAsk.at,
                    onDismiss: canDismiss ? { dismissAppearance() } : nil
                )
            }
            switch presentation {
            case .inlineDraft(let info):
                if let card = liveAsk.requestForOwner {
                    ThreadDraftRequestBody(
                        ask: liveAsk,
                        card: card,
                        info: info,
                        requiresExpandGate: info.needsExpansionBeforeApproval,
                        requestButtonID: AID.askRow(liveAsk.ref)
                    )
                } else {
                    ItemRow(ask: liveAsk)
                }
            case .inlineAction(let info):
                if let card = liveAsk.requestForOwner {
                    ThreadActionRequestBody(
                        ask: liveAsk,
                        card: card,
                        info: info,
                        requiresExpandGate: info.needsExpansionBeforeApproval,
                        requestButtonID: AID.askRow(liveAsk.ref)
                    )
                } else {
                    ItemRow(ask: liveAsk)
                }
            case .row:
                if isIndependent, let reason = ThreadRequestPresentation.standaloneReason(for: liveAsk) {
                    MarkdownView(text: reason, isAnswer: true)
                }
                ItemRow(ask: liveAsk)
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .id(liveAsk.ref)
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
/// and its clock time, with a quiet dismiss button to hide the thread appearance while leaving the work open.
/// Omitted when a request directly follows an explicit answer turn.
private struct FromLifeSeparator: View {
    let ref: String
    let at: Date?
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
                    if let timeLabel {
                        Text(timeLabel)
                            .font(.monoDetail)
                            .foregroundStyle(Palette.muted)
                    }
                }
                .fixedSize(horizontal: true, vertical: false)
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
