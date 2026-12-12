import LifeWire
import LifeUI
import SwiftUI

/// An ask's answers inline under its card (Option A): why his last tap failed, the pills with their live progress
/// (`Sending…` / `Confirming…`, then `✓ Sent` / `✓ Done`), Later's time picker, and Undo. Every pill is an option's id;
/// the screen answers it.
struct AskActionsSection: View {
    let ask: RequestThreadItem
    /// The card as Life has it, else as it was when he answered.
    let decision: RequestForOwner?
    let action: ActionState<ActionProof>
    let tapped: String?
    /// His words for an answer that takes them: until he writes some, that answer waits.
    let words: String
    /// While his change to the draft is redone, Send waits.
    let isRedoing: Bool
    let isEditingThisDraft: Bool
    @Binding var isConfirmingUndo: Bool
    let answer: (String) -> Void
    /// Done on a multi-select card: the options he ticked, sent together.
    let answerPicks: ([String]) -> Void
    let later: (Date?) -> Void
    /// The next card, with no answer: Skip on a card about who someone is.
    let skip: () -> Void
    let undo: () -> Void
    @Environment(LifeStore.self) private var life

    /// "Pick a time…" on Later: the date picker in place under the answers, and the time he is picking.
    @State private var isPickingLater = false
    @State private var laterPick = Date()
    /// On a multi-select card, the options he ticked (the recommended one at first).
    @State private var ticked: Set<String>?

    /// Done's id on a multi-select card: its tap sends what he ticked.
    static let donePicks = OwnerRequestNotification.Pill.donePicks

    /// The id of a contacts card's "Yes": its guess of who it is.
    static let guess = OwnerRequestNotification.Pill.guess

    private var isSend: Bool { decision?.options.first { $0.id == tapped }?.outgoing == true }
    /// His tap acts once outside Life (sends, adds an event, starts a run): a failure that may have done it is never
    /// tried again from here. Any other answer is safe to tap again.
    private var isOnce: Bool {
        decision?.options.first { $0.id == tapped }.map { $0.outgoing == true || $0.adds == true || $0.runs == true }
            ?? false
    }
    private var isConfirmed: Bool { tapped != nil && action.isConfirmed(isSend: isSend) }
    private var failure: ActionFailure? { if case .failed(let failure, _) = action { failure } else { nil } }
    /// What he picked on a card answered before this screen opened: its pill stays, ticked, the others off.
    private var picked: String? {
        guard tapped == nil, !ask.isAnswerable else { return nil }
        let answers = decision.map { AskLook(decision: $0).answers } ?? []
        if decision?.isMultiSelect == true, ask.closed?.answer?.options.count ?? 0 > 0,
            ask.closed?.answer?.options.contains(where: { id in answers.contains { $0.id == id && $0.plainNo != true } }
            )
                == true
        {
            return Self.donePicks
        }
        return ask.closed?.answer?.options.first { id in answers.contains { $0.id == id } }
    }

    var body: some View {
        if !isConfirmed, let failure {
            Text(failure.line(sends: isSend, checking: decision?.draft?.channel))
                .font(.line)
                .foregroundStyle(Palette.flag)
                .fixedSize(horizontal: false, vertical: true)
                .accessibilityIdentifier(AID.askFailure(ask.ref))
        }

        if let decision, ask.isAnswerable || isConfirmed || picked != nil, !life.cards.isQueued(ask.ref),
            !isEditingThisDraft
        {
            pills(decision)
        }

        if isConfirmingUndo || (action.isRunning && ask.undoLine != nil) {
            SentLine(
                phase: action.isRunning ? .undoing : .confirming(ask.undoLine ?? ""),
                undo: undo,
                keep: { isConfirmingUndo = false },
                undoID: AID.askUndo(ask.ref)
            )
            .appears(Motion.fade)
        } else if ask.undoLine != nil || ask.state == .later, !action.isRunning {
            Button(GlanceCopy.undo, action: undo)
                .buttonStyle(.pill(.quiet, size: .compact))
                .accessibilityIdentifier(AID.askUndo(ask.ref))
        }
    }

    /// What he ticked on a multi-select card: his own ticks, else the recommended one; once answered, his answer.
    private func ticked(_ decision: RequestForOwner) -> Set<String> {
        if let answered = ask.closed?.answer?.options, !ask.isAnswerable { return Set(answered) }
        // The recommended one comes ticked only when it is a row he can untick (never the plain no or a hidden one).
        let rows = AskLook(decision: decision).answers.filter { $0.plainNo != true }.map(\.id)
        return ticked ?? Set([decision.recommended].compactMap(\.self).filter(rows.contains))
    }

    /// A multi-select card's options, each ticked or not by his tap, one to a line, before Done.
    @ViewBuilder private func toggles(_ decision: RequestForOwner, look: AskLook) -> some View {
        let on = ticked(decision)
        let isLocked = !ask.isAnswerable || action.isRunning || isConfirmed
        VStack(spacing: Metrics.Spacing.s) {
            ForEach(look.answers.filter { $0.plainNo != true }, id: \.id) { option in
                let isOn = on.contains(option.id)
                Button {
                    ticked = isOn ? on.subtracting([option.id]) : on.union([option.id])
                } label: {
                    HStack(spacing: Metrics.Spacing.s) {
                        Text(look.label(option)).frame(maxWidth: .infinity, alignment: .leading)
                        Glyph(.tick, size: 14).foregroundStyle(Palette.ok).opacity(isOn ? 1 : 0)
                            .accessibilityHidden(true)
                    }
                }
                .buttonStyle(.pill(.quiet, size: .row))
                .accessibilityAddTraits(isOn ? .isSelected : [])
                .accessibilityIdentifier(AID.askAnswer(ask.ref, option.id))
                .disabled(isLocked)
            }
        }
    }

    /// An option's words on its pill: once his tap on it failed, what became of it.
    private func label(_ option: RequestForOwner.Option, look: AskLook) -> String {
        guard !isConfirmed, let failure, option.id == tapped else { return look.label(option) }
        guard isOnce else { return PhoneCopy.tryAgain }
        return failure.mayHaveHappened ? GlanceCopy.mayHaveGone : GlanceCopy.notSent
    }

    private func pickLater(_ choice: LaterChoice?) {
        let now = life.now()
        if let current = choice?.atTap(now: now, calendar: .current) {
            later(current.until)
        } else {
            laterPick = now.addingTimeInterval(3600)
            isPickingLater = true
        }
    }

    @ViewBuilder private func pills(_ decision: RequestForOwner) -> some View {
        let look = AskLook(decision: decision)
        if decision.isMultiSelect { toggles(decision, look: look) }
        let options = decision.isMultiSelect ? look.answers.filter { $0.plainNo == true } : look.answers
        let multi = decision.isMultiSelect ? [AnswerPills.Answer(id: Self.donePicks, label: GlanceCopy.done)] : []
        let hasGuess = look.guess != nil
        let pick =
            decision.isMultiSelect
            // With two or more answers Life recommends the first; its put-off option, drawn as Later, is one of them.
            ? Self.donePicks
            : decision.recommended
                ?? (options.count + (decision.options.contains(where: \.isPutOff) ? 1 : 0) > 1
                    ? options.first?.id : nil)
        let handedPassed = action.steps.contains { $0.kind == .handed && $0.passedAt != nil }
        let blocked = !isConfirmed && isOnce && failure?.canTryAgain == false ? tapped : nil
        // Never a second send, event or run Life refuses (`mayHaveHappened` or `retry == .no`); any other answer stays
        // on as Try again. A name's pill ("Someone else…") stays on: its tap opens the field for the name.
        let disabled = Set(
            options.filter { option in
                (option.takes == .note && words.isEmpty)
                    || option.id == blocked || (isRedoing && option.outgoing == true)
            }.map(\.id)
                + (decision.isMultiSelect && ticked(decision).isEmpty ? [Self.donePicks] : []))

        // His tap's pill, when it is one of these (a person picked on the card has none).
        let tappedPill = tapped.flatMap { id in
            id == AnswerPills.later || id == Self.donePicks || options.contains { $0.id == id } ? id : nil
        }
        // A send's arrow, unless its pill now says what became of his tap.
        let sends = decision.options.first { $0.outgoing == true }.flatMap {
            $0.id == tapped && failure != nil && !isConfirmed ? nil : $0.id
        }

        AnswerPills(
            answers: (hasGuess ? [.init(id: Self.guess, label: GlanceCopy.yes)] : []) + multi
                + options.map { .init(id: $0.id, label: label($0, look: look)) }
                + (decision.isAboutWho ? [.init(id: AnswerPills.skip, label: UICopy.skip)] : []),
            recommended: hasGuess ? Self.guess : pick,
            sends: sends,
            hasLater: !decision.isAboutWho,
            isOneRow: look.isYesNo,
            busy: action.isRunning ? tappedPill : nil,
            busyLabel: isSend && action.isRunning ? (handedPassed ? GlanceCopy.confirming : UICopy.sending) : nil,
            confirmed: (isConfirmed && tappedPill != AnswerPills.later ? tappedPill : picked).map { id in
                if id == Self.donePicks { return (id: id, label: GlanceCopy.done) }
                let option = decision.options.first { $0.id == id }
                // A send Life never saw go keeps its own words, never "Sent".
                let isUnsent = id == picked && option?.outgoing == true && ask.closed?.sent == nil
                return (
                    id: id,
                    label: isUnsent ? option.map(look.label) ?? GlanceCopy.done : option?.doneLabel ?? GlanceCopy.done
                )
            },
            disabled: disabled,
            identify: { id in
                id == Self.donePicks || options.contains { $0.id == id } ? AID.askAnswer(ask.ref, id) : nil
            },
            say: { id in
                if id == AnswerPills.skip { return skip() }
                if id == Self.donePicks {
                    let all = ticked(decision)
                    return answerPicks(decision.options.map(\.id).filter(all.contains))
                }
                answer(id)
            },
            laterChoices: LaterChoice.choices(
                now: life.now(), calendar: .current,
                canWaitForChange: decision.matter != nil && decision.deadline == nil),
            pickLater: pickLater
        )
        if isPickingLater {
            HStack(spacing: Metrics.Spacing.s) {
                DatePicker(UICopy.pickTime, selection: $laterPick, in: life.now()...)
                    .labelsHidden()
                Button(UICopy.later) {
                    guard laterPick > life.now() else { return pickLater(nil) }
                    isPickingLater = false
                    later(laterPick)
                }
                .buttonStyle(.pill(.filled, size: .compact))
            }
            .appears(Motion.fade)
        }
    }
}
