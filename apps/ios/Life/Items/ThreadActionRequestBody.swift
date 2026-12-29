import LifeThreadState
import LifeUI
import LifeWire
import SwiftUI

/// Shared inline actionable body for everyday non-draft requests (simple choices, multi-select, note choices,
/// payments with copyable details and bank handoff, links, places, events, and calls), reused by standalone
/// `ThreadRequestView` and grouped expansion in `CardList`.
/// Reuses `AskLook`, `RequestCard`, `RichVisualView`, `Field`, `CardMoreMenu`, `AskActionsSection`, and
/// `LifeStore.answerTapped` with exact `cardVersion`, pairing authorization, and no duplicate renderer.
struct ThreadActionRequestBody: View {
    let ask: RequestThreadItem
    let card: RequestForOwner
    let info: ThreadRequestPresentation.InlineAction
    let rowID: UUID
    let requiresExpandGate: Bool
    let isBusy: Bool
    @Binding var rowState: ThreadRequestRowState
    @Binding var words: String
    @Binding var tapped: String?
    @Binding var isConfirmingUndo: Bool
    @Binding var inProgress: AskInProgressState
    var isOnTheirMatter = false
    var hidesTitle = false
    var requestButtonID: String?
    var onDismiss: (() -> Void)?

    @Environment(LifeStore.self) private var life
    @ScaledMetric(relativeTo: .body) private var faceSize: CGFloat = 15
    @Environment(ThreadRequests.self) private var cards
    @Environment(OutsideThreadDoor.self) private var door: OutsideThreadDoor?

    private var look: AskLook { AskLook(requestForOwner: card) }
    private var title: String { look.title(fallback: info.title) }
    private var action: ActionState<ActionProof> {
        life.cardActionState(for: ask.ref, version: card.cardVersion)
    }
    private var showsFullBody: Bool { !requiresExpandGate }

    private var isInteractive: Bool {
        ask.isAnswerable && !cards.isQueued(ask.ref) && !isBusy
    }

    private var shownFace: ItemFace? {
        if let face = look.face {
            if !isOnTheirMatter { return face }
            switch face {
            case .party, .network: return face
            default: return nil
            }
        }
        guard !isOnTheirMatter else { return nil }
        if let key = [card.icon, card.shownMatter?.icon].compactMap(\.self).first(where: LifeIcon.has) {
            return .icon(key)
        }
        return .mark(.bubble)
    }

    private var subtitle: String {
        // Under its folded row's header, the date already stands above.
        if isOnTheirMatter || hidesTitle { return PhoneCopy.viewRequest }
        if let deadline = card.deadline {
            return "Due \(deadline.relativeDay(now: life.now())) · \(PhoneCopy.viewRequest)"
        }
        if let matterName = card.shownMatter?.name, !matterName.isEmpty {
            return "\(matterName) · \(PhoneCopy.viewRequest)"
        }
        return PhoneCopy.viewRequest
    }

    private var statusOutcome: AnswerOutcome? {
        let live = AnswerOutcome.of(
            action,
            option: card.options.first { $0.id == tapped },
            needs: card.needs,
            doneSeenBy: card.doneSeenBy,
            now: life.now()
        )
        let shown = AnswerOutcome.shown(live: live, ask: ask)
        guard let shown,
            shown.state == .looking || shown.state == .waitingOnSomeone || shown.state == .later
        else { return nil }
        return shown
    }

    private var overflowMenuItems: [CardMoreMenu.Item] {
        guard ask.isAnswerable, !cards.isQueued(ask.ref) else { return [] }
        let isAnswered = tapped != nil && tapped != AnswerPills.later && !ask.isAnswerable
        return look.overflowAnswers.map { option in
            let isOutwardBlocked = life.isOutOfReach && SendTap.isOutwardAction(option, on: card)
            return CardMoreMenu.Item(
                id: option.id,
                label: look.label(option),
                effect: card.effect(for: option, now: life.now()),
                role: card.isDrop(option) ? .destructive : nil,
                isDisabled: isBusy || isAnswered || isOutwardBlocked,
                accessibilityID: AID.askAnswer(ask.ref, option.id)
            ) {
                answer(option.id)
            }
        }
    }

    var body: some View {
        VStack(alignment: .leading, spacing: Metrics.Spacing.m) {
            headerRow
            if let statusLine = statusOutcome?.line, !statusLine.isEmpty {
                HStack(spacing: Metrics.Spacing.xs) {
                    if statusOutcome?.state == .looking {
                        Spinner(size: .small)
                            .foregroundStyle(Palette.muted)
                    }
                    Text(statusLine)
                        .font(.line)
                        .foregroundStyle(Palette.muted)
                        .fixedSize(horizontal: false, vertical: true)
                }
            }

            if showsFullBody {
                expandedContent
                if rowState.isFullContentExpanded, !isBusy {
                    Button(PhoneCopy.showLess) {
                        Motion.animate(Motion.standard) {
                            _ = rowState.collapseFullContent(isBusy: isBusy)
                        }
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
    }

    private var headerRow: some View {
        HStack(alignment: .center, spacing: Metrics.Spacing.s) {
            Button {
                door?.open(.ask(.ref(ask.ref)), zoom: .from(zoomID(rowID)))
            } label: {
                HStack(spacing: Metrics.Spacing.s) {
                    if !hidesTitle, let face = shownFace {
                        ItemDisc(face: face, bare: faceSize)
                            .frame(width: faceSize + 2)
                    }
                    VStack(alignment: .leading, spacing: Metrics.Spacing.optical) {
                        if !hidesTitle {
                            Text(title)
                                .font(.rowTitle)
                                .foregroundStyle(Palette.fg)
                                .accessibleLineLimit(2)
                                .fixedSize(horizontal: false, vertical: true)
                        }
                        HStack(spacing: Metrics.Spacing.xs) {
                            Text(subtitle)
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
            .pageZoomSource(zoomID(rowID))
            .identified(requestButtonID)

            if showsFullBody, !overflowMenuItems.isEmpty {
                CardMoreMenu(items: overflowMenuItems)
                    .frame(minWidth: Metrics.tapTarget, minHeight: Metrics.tapTarget)
            }
            if let onDismiss {
                ThreadRequestDismissButton(ref: ask.ref, action: onDismiss)
            }
        }
    }

    @ViewBuilder private var expandedContent: some View {
        if let visual = card.activeVisual {
            if let lead = card.leadQuestion(beside: title, drawsPeople: true) {
                MarkdownView(text: lead, isAnswer: true)
            }
            RichVisualView(visual: visual)
        } else if info.kind == .call {
            if let line = info.question, !line.isEmpty {
                Text(line)
                    .font(.line)
                    .foregroundStyle(Palette.muted)
                    .accessibleLineLimit(1)
            }
        } else {
            if let lead = card.leadQuestion(beside: title, drawsPeople: true) {
                MarkdownView(text: lead, isAnswer: true)
            }
            if let contextText = card.leadContext(beside: title) {
                MarkdownView(text: contextText, isAnswer: true)
            }
        }

        // Reuse the single shared `RequestCard` body (payment copy rows, QR pay code, bank app shortcut, link card,
        // place preview, event box, call box, and footer) with no duplicate renderer.
        look.body { _ in }
            .disabled(!isInteractive)

        if let wordsOption = look.answers.first(where: { $0.takes == .note }) {
            Field(prompt: GlanceCopy.yourWords, text: $words, recoveryTarget: "card:\(ask.ref)") {
                if !words.trimmingCharacters(in: .whitespaces).isEmpty { answer(wordsOption.id) }
            }
            .disabled(!isInteractive)
            .appears(Motion.fade)
        }

        AskActionsSection(
            ask: ask,
            requestForOwner: card,
            action: action,
            tapped: tapped,
            words: words,
            isRedoing: false,
            isEditingThisDraft: false,
            drawsAnswers: true,
            isConfirmingUndo: $isConfirmingUndo,
            inProgress: $inProgress,
            answer: { id in answer(id) },
            answerPicks: { ids in answerPicks(ids) },
            later: { later() },
            skip: {},
            cancelQueued: { cancelQueued() }
        ) { undoTapped() }
        .id("\(ask.ref):\(card.cardVersion)")
    }

    private var clippedPreview: some View {
        VStack(alignment: .leading, spacing: Metrics.Spacing.s) {
            if !info.collapsedPreview.isEmpty {
                Text(info.collapsedPreview)
                    .font(.body15)
                    .foregroundStyle(Palette.fg)
                    .lineLimit(3)
                    .fixedSize(horizontal: false, vertical: true)
                    .frame(maxWidth: .infinity, alignment: .leading)
            }
            Button {
                Motion.animate(Motion.standard) { rowState.expandFullContent() }
            } label: {
                TintPill(title: PhoneCopy.showDetails)
            }
            .buttonStyle(.plain)
            .frame(minHeight: Metrics.tapTarget)
            .accessibilityIdentifier(AID.askExpand(ask.ref))
        }
    }

    private func answer(_ id: String) {
        if id == AnswerPills.later { later(); return }
        guard let option = card.options.first(where: { $0.id == id }) else { return }
        // Route once-only actions (e.g. calendar adds or outgoing) to detail so collapse/dismiss+Undo never resets re-tap guards.
        if option.adds == true || option.outgoing == true {
            door?.open(.ask(.ref(ask.ref)), zoom: .from(zoomID(rowID)))
            return
        }
        let isLater = option.role == .later || option.role == .putOff
        let note: String? = option.takes == .note ? words : (card.isHandOver(option) ? card.goal : nil)
        tap(
            AnswerRequest(
                ref: ask.ref,
                options: [option.id],
                note: note,
                cardVersion: isLater ? nil : card.cardVersion
            ))
    }

    private func answerPicks(_ ids: [String]) {
        if ids.contains(where: { id in
            card.options.first(where: { $0.id == id }).map { $0.adds == true || $0.outgoing == true } == true
        }) {
            door?.open(.ask(.ref(ask.ref)), zoom: .from(zoomID(rowID)))
            return
        }
        tap(
            AnswerRequest(ref: ask.ref, options: ids, cardVersion: card.cardVersion),
            showing: AppPillID.donePicks
        )
    }

    private func tap(_ request: AnswerRequest, showing pill: String? = nil) {
        let pill = pill ?? request.options.first
        life.forget(.answer(ref: request.ref))
        tapped = pill
        let target = life.pairedLife
        let ref = ask.ref
        Task {
            let sent = await life.answerTapped(request, on: card, for: target)
            if !sent, tapped == pill {
                tapped = nil
                return
            }
            if case .succeeded(.answered(let result), _) = life.state(of: .answer(ref: ref)),
                result.leavesOpen, tapped == pill
            {
                tapped = nil
            }
        }
    }

    private func later() {
        life.forget(.answer(ref: ask.ref))
        tapped = AnswerPills.later
        let target = life.pairedLife
        Task { await life.later(ask.ref, for: target) }
    }

    private func cancelQueued() {
        tapped = nil
        Motion.animate { life.cancelQueued(ask.ref) }
    }

    private func undoTapped() {
        if ask.undoLine?.isEmpty == false, !isConfirmingUndo {
            isConfirmingUndo = true
        } else {
            isConfirmingUndo = false
            tapped = nil
            let target = life.pairedLife
            Task { await life.undo(ask.ref, for: target) }
        }
    }

    private var menu: some View {
        RequestRowMenu(ask: ask, copyTitle: title)
    }
}
