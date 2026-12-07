import LifeConnector
import SwiftUI

/// An ask's answers inline under its card (Option A): why his last tap failed, the pills with their live progress
/// (`Sending…` / `Confirming…`, then `✓ Sent` / `✓ Done`), Later's time picker, and Undo. Every pill is an option's id;
/// the screen answers it.
struct AskActionsSection: View {
    let ask: ThreadAsk
    /// The card as Life has it, else as it was when he answered.
    let check: Decision?
    let action: ActionState<ActionProof>
    let tapped: String?
    /// His words for an answer that takes them: until he writes some, that answer waits.
    let words: String
    /// While his change to the draft is redone, Send waits.
    let isRedoing: Bool
    let isEditingThisDraft: Bool
    @Binding var isConfirmingUndo: Bool
    let answer: (String) -> Void
    let later: (Date?) -> Void
    /// The next card, with no answer: Skip on a card about who someone is.
    let skip: () -> Void
    let undo: () -> Void
    @Environment(LifeStore.self) private var life

    /// "Pick a time…" on Later: the date picker in place under the answers, and the time he is picking.
    @State private var isPickingLater = false
    @State private var laterPick = Date()

    /// The id of a contacts card's "Yes": its guess of who it is.
    static let guess = "guess"

    private var isSend: Bool { check?.options.first { $0.id == tapped }?.outgoing == true }
    private var isConfirmed: Bool { tapped != nil && action.isConfirmed(isSend: isSend) }
    private var failure: ActionFailure? { if case .failed(let failure, _) = action { failure } else { nil } }
    /// What he picked on a card answered before this screen opened: its pill stays, ticked, the others off.
    private var picked: String? {
        guard tapped == nil, !ask.isAnswerable else { return nil }
        let answers = check.map { AskLook(check: $0).answers } ?? []
        return ask.closed?.answer?.options.first { id in answers.contains { $0.id == id } }
    }

    var body: some View {
        if !isConfirmed, let failure {
            Text(failure.line(checking: check?.draft?.channel))
                .font(.line)
                .foregroundStyle(Palette.flag)
                .fixedSize(horizontal: false, vertical: true)
                .accessibilityIdentifier(AID.askFailure(ask.ref))
        }

        if let check, ask.isAnswerable || isConfirmed || picked != nil, !life.asks.isQueued(ask.ref),
            !isEditingThisDraft
        {
            pills(check)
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
            Button("Undo", action: undo)
                .buttonStyle(.pill(.quiet, size: .compact))
                .accessibilityIdentifier(AID.askUndo(ask.ref))
        }
    }

    /// An option's words on its pill: once his tap on it failed, what became of it.
    private func label(_ option: Decision.Option, look: AskLook) -> String {
        guard !isConfirmed, let failure, option.id == tapped else { return look.label(option) }
        return failure.mayHaveHappened ? "May have gone" : "Not sent"
    }

    @ViewBuilder private func pills(_ check: Decision) -> some View {
        let look = AskLook(check: check)
        let options = look.answers
        let hasGuess = look.guess != nil
        let pick = check.recommended ?? (options.count > 1 ? options.first?.id : nil)
        let handedPassed = action.steps.contains { $0.id == "handed" && $0.passedAt != nil }
        let blocked = !isConfirmed && failure?.canTryAgain == false ? tapped : nil
        // Never a second send or a retry Life refuses (`mayHaveHappened` or `retry == .no`). A name's pill ("Someone
        // else…") stays on: its tap opens the field for the name.
        let disabled = Set(
            options.filter { option in
                (option.takes == .note && words.isEmpty)
                    || option.id == blocked || (isRedoing && option.outgoing == true)
            }.map(\.id))

        // His tap's pill, when it is one of these (a person picked on the card has none).
        let tappedPill = tapped.flatMap { id in id == AnswerPills.later || options.contains { $0.id == id } ? id : nil }
        // A send's arrow, unless its pill now says what became of his tap.
        let sends = check.options.first { $0.outgoing == true }.flatMap {
            $0.id == tapped && failure != nil && !isConfirmed ? nil : $0.id
        }

        AnswerPills(
            answers: (hasGuess ? [.init(id: Self.guess, label: "Yes")] : [])
                + options.map { .init(id: $0.id, label: label($0, look: look)) }
                + (check.isAboutWho ? [.init(id: AnswerPills.skip, label: UICopy.skip)] : []),
            recommended: hasGuess ? Self.guess : pick,
            sends: sends,
            hasLater: !check.isAboutWho,
            isOneRow: look.isYesNo,
            busy: action.isRunning ? tappedPill : nil,
            busyLabel: isSend && action.isRunning ? (handedPassed ? "Confirming…" : UICopy.sending) : nil,
            confirmed: (isConfirmed && tappedPill != AnswerPills.later ? tappedPill : picked).map { id in
                let option = check.options.first { $0.id == id }
                // A send Life never saw go keeps its own words, never "Sent".
                let isUnsent = id == picked && option?.outgoing == true && ask.closed?.sent == nil
                return (id: id, label: isUnsent ? option.map(look.label) ?? "Done" : option?.doneLabel ?? "Done")
            },
            disabled: disabled,
            identify: { id in options.contains { $0.id == id } ? AID.askAnswer(ask.ref, id) : nil },
            say: { id in id == AnswerPills.skip ? skip() : answer(id) },
            laterChoices: LaterChoice.choices(now: life.now(), calendar: .current, isOnMatter: check.matter != nil),
            pickLater: { choice in
                if let choice {
                    later(choice.until)
                } else {
                    laterPick = life.now().addingTimeInterval(3600)
                    isPickingLater = true
                }
            }
        )
        if isPickingLater {
            HStack(spacing: Metrics.Spacing.s) {
                DatePicker(UICopy.pickTime, selection: $laterPick, in: life.now()...)
                    .labelsHidden()
                Button(UICopy.later) {
                    isPickingLater = false
                    later(laterPick)
                }
                .buttonStyle(.pill(.filled, size: .compact))
            }
            .appears(Motion.fade)
        }
    }
}
