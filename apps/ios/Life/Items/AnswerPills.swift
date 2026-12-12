import LifeWire
import LifeUI
import SwiftUI

struct AnswerPills: View {
    /// One answer: the id a tap answers with (an option's), and the words on its pill. Every other property names
    /// answers by id, so two pills with the same words stay two answers.
    struct Answer: Hashable {
        let id: String
        let label: String

        init(id: String, label: String) { (self.id, self.label) = (id, label) }
        /// An answer whose words are its id (the gallery's samples).
        init(_ label: String) { self.init(id: label, label: label) }
    }

    /// The Later pill's id.
    static let later = OwnerRequestNotification.later
    /// Skip's id: no answer, the next card (a card about who someone is has it in Later's place).
    static let skip = OwnerRequestNotification.Pill.skip

    let answers: [Answer]
    var recommended: String?
    /// The answer that sends a draft: its words, then the send arrow.
    var sends: String?
    var hasLater = true
    /// A yes/no question: answers share a row, the likelier one filled and last.
    var isOneRow = false
    var busy: String?
    /// Live progress text shown in place of the busy pill's label (e.g. "Sending…", "Confirming…").
    var busyLabel: String?
    /// Confirmed pill that morphed to calm sage (`Palette.ok`) with a checkmark (e.g. `(id: "send", label: "Sent")`).
    var confirmed: (id: String, label: String)?
    /// The answers that cannot be tapped yet (one that takes his words, before he wrote them).
    var disabled: Set<String> = []
    /// The id of an answer's button, for the end-to-end tests.
    var identify: (String) -> String? = { _ in nil }
    var say: (String) -> Void = { _ in }
    /// Later asks when: its choices in the system's menu, then "Pick a time…" (`pickLater(nil)`). None: a plain Later.
    var laterChoices: [LaterChoice] = []
    var pickLater: (LaterChoice?) -> Void = { _ in }
    @Environment(\.dynamicTypeSize) private var size

    var body: some View {
        let recommended = answers.first { $0.id == recommended }
        let rest =
            (hasLater && recommended?.id != Self.later ? [Answer(id: Self.later, label: UICopy.later)] : [])
            + answers.filter { $0.id != recommended?.id && !(hasLater && $0.id == Self.later) }
        let oneRow = isOneRow && !size.isAccessibilitySize
        VStack(spacing: Metrics.Spacing.s) {
            if !oneRow, let recommended {
                pill(recommended, .filled)
            }
            if oneRow {
                HStack(spacing: Metrics.Spacing.s) {
                    ForEach(rest, id: \.id) { pill($0, .quiet) }
                    if let recommended { pill(recommended, .filled) }
                }
            } else {
                // At the largest sizes each answer gets the full width: a word is never broken to fit two.
                PairsOrStack(spacing: Metrics.Spacing.s, isStacked: size.isAccessibilitySize) {
                    ForEach(rest, id: \.id) { pill($0, .quiet) }
                }
            }
        }
        .allowsHitTesting(busy == nil && confirmed == nil)
    }

    private func pill(_ answer: Answer, _ kind: PillStyle.Kind) -> some View {
        let isBusy = answer.id == busy
        let isConfirmed = answer.id == confirmed?.id
        let isDimmed = (busy != nil && !isBusy) || (confirmed != nil && !isConfirmed)
        return Group {
            if answer.id == Self.later, !laterChoices.isEmpty, !isBusy {
                Menu {
                    ForEach(laterChoices, id: \.label) { choice in Button(choice.label) { pickLater(choice) } }
                    Button(UICopy.pickTime) { pickLater(nil) }
                } label: {
                    Text(answer.label)
                }
                .menuStyle(.button)
            } else {
                answerButton(answer, isBusy: isBusy, isConfirmed: isConfirmed)
            }
        }
        .identified(identify(answer.id))
        .disabled(disabled.contains(answer.id) || isDimmed)
        .answerPill(kind, isBusy: isBusy, isDone: isConfirmed, isDimmed: isDimmed)
    }

    private func answerButton(_ answer: Answer, isBusy: Bool, isConfirmed: Bool) -> some View {
        Button {
            say(answer.id)
        } label: {
            HStack(spacing: Metrics.Spacing.s) {
                if isConfirmed {
                    Glyph(.tick, size: 14).accessibilityHidden(true)
                    Text(confirmed?.label ?? answer.label)
                } else {
                    Text(isBusy ? (busyLabel ?? answer.label) : answer.label)
                    if !isBusy, answer.id == sends { Glyph(.send, size: 14).accessibilityHidden(true) }
                }
            }
        }
    }
}
