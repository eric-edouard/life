import LifeConnector
import SwiftUI

/// An ask's answers inline under its card (Option A): why his last tap failed, the pills with their live progress
/// (`Sending…` / `Confirming…`, then `✓ Sent` / `✓ Done`), Later's time picker, and Undo. Every pill is an option's id;
/// the screen answers it.
struct AskActionsSection: View {
    let ask: ThreadAsk
    /// The card as Life has it, else as it was when he answered.
    let check: Check?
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
    let undo: () -> Void
    @Environment(LifeStore.self) private var life

    /// "Pick a time…" on Later: the date picker in place under the answers, and the time he is picking.
    @State private var isPickingLater = false
    @State private var laterPick = Date()

    /// The id of a contacts card's "Yes": its guess of who it is.
    static let guess = "guess"

    /// Whether his tap went through: a send only once Life proved it `sent`, so an edit or undo sharing the card's
    /// action never flashes `✓ Sent`; a look that saw nothing sure keeps the card open, its line read and tapped again.
    static func isConfirmed(_ action: ActionState<ActionProof>, isSend: Bool) -> Bool {
        if isSend { return DraftDelivery(action) == .sent }
        if case .succeeded(.answered(let result), _) = action, result.leavesOpen { return false }
        return action.isDone(isSend: false)
    }

    private var isSend: Bool { check?.options.first { $0.id == tapped }?.outgoing == true }
    private var isConfirmed: Bool { tapped != nil && Self.isConfirmed(action, isSend: isSend) }
    private var failure: ActionFailure? { if case .failed(let failure, _) = action { failure } else { nil } }

    var body: some View {
        if !isConfirmed, let failure {
            Text(failure.line(checking: check?.draft?.channel))
                .font(.line)
                .foregroundStyle(Palette.flag)
                .fixedSize(horizontal: false, vertical: true)
                .accessibilityIdentifier(AID.askFailure(ask.ref))
        }

        if let check, ask.isAnswerable || isConfirmed, !life.isQueued(ask.ref), !isEditingThisDraft {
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
    private func label(_ option: Check.Option, look: AskLook) -> String {
        guard !isConfirmed, let failure, option.id == tapped else { return look.label(option) }
        return failure.mayHaveHappened ? "May have gone" : "Not sent"
    }

    @ViewBuilder private func pills(_ check: Check) -> some View {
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
                + options.map { .init(id: $0.id, label: label($0, look: look)) },
            recommended: hasGuess ? Self.guess : pick,
            sends: sends,
            isOneRow: look.isYesNo,
            busy: action.isRunning ? tappedPill : nil,
            busyLabel: isSend && action.isRunning ? (handedPassed ? "Confirming…" : UICopy.sending) : nil,
            confirmed: isConfirmed && tappedPill != AnswerPills.later
                ? tappedPill.map { (id: $0, label: isSend ? "Sent" : "Done") } : nil,
            disabled: disabled,
            identify: { id in options.contains { $0.id == id } ? AID.askAnswer(ask.ref, id) : nil },
            say: answer,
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
        .padding(.top, Metrics.Spacing.s)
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
