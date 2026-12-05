import LifeConnector
import SwiftUI

/// An ask: a header (its question, why in one line), the draft as its chat (`DraftBlock`) with its quick edits, and
/// the answers, on a `wash` with no edge. On its own it opens with the item's header, a disc, the question and its line,
/// as the prototype's ask page does. A spending stop carries one small line of amounts under the why. Inside a thread
/// item (`isInItem`) it has no wash and no side padding of its own, and no header: the item's is the page's.
struct AskCard: View {
    let question: String
    var why: String?
    var icon = Glyph.Mark.bubble
    var check: Check?
    var edits: [String] = []
    /// The quick edit tapped last, while Life changes the draft.
    var editing: String?
    var amounts: String?
    let answers: [String]
    var recommended: String?
    var busy: String?
    /// The words an answer takes (a note, a name): a field over the answers while it is set.
    var taking: Binding<String>?
    var disabled: Set<String> = []
    var identify: (String) -> String? = { _ in nil }
    var say: (String) -> Void = { _ in }
    /// Sends the words of `taking` by the answer that takes them: Return in the field, or its Save.
    var submit: (() -> Void)?
    /// A tap on one of the draft's quick edits.
    var edit: (String) -> Void = { _ in }
    var isInItem = false
    /// A card of Life's own by kind (`AskLook`): its words to read along, its people, its needs.
    var look: AskLook?
    var pick: (Party) -> Void = { _ in }
    var tell: AnswerPills.Tell?

    var body: some View {
        VStack(alignment: .leading, spacing: Metrics.Spacing.m) {
            // Inside an item the row's own header is the title: its question is not said again.
            if !isInItem, check?.draft == nil {
                HStack(spacing: Metrics.Spacing.m) {
                    Glyph(icon, size: 22).foregroundStyle(Palette.muted)
                        .frame(width: Metrics.askDisc, height: Metrics.askDisc).background(Palette.tint, in: .circle)
                        .accessibilityHidden(true)
                    Text(question).font(.header).multilineTextAlignment(.leading)
                }
            }
            // Why it asks, Markdown (a guess's quoted words and where they were said): the prototype's `.why`.
            if let why, check?.draft == nil { MarkdownView(text: why, paragraph: .line, tone: Palette.muted) }
            if let amounts { Text(amounts).font(.meta).foregroundStyle(Palette.faint) }
            if let check, let draft = DraftBlock(check: check, isBoxed: false, why: why) {
                draft
                if !edits.isEmpty { EditChips(edits: edits, busy: editing, pick: edit) }
            }
            if let look { look.body(pick: pick) }
            if let taking {
                HStack(spacing: Metrics.Spacing.s) {
                    Field(prompt: "Your words", text: taking).onSubmit { submit?() }.submitLabel(.done)
                    if let submit {
                        Button("Save", action: submit).buttonStyle(.pill(.filled, size: .compact))
                            .disabled(taking.wrappedValue.trimmingCharacters(in: .whitespaces).isEmpty)
                    }
                }
            }
            AnswerPills(
                answers: answers.map(AnswerPills.Answer.init), recommended: recommended,
                sends: check?.options.first { $0.outgoing == true }.map { look?.label($0) ?? $0.label },
                isOneRow: look?.isYesNo == true, busy: busy,
                disabled: disabled, identify: identify, say: say, tell: tell
            )
        }
        .padding(.vertical, isInItem ? 0 : Metrics.Spacing.l).padding(.horizontal, isInItem ? 0 : Metrics.Spacing.l)
        .frame(maxWidth: .infinity, alignment: .leading).washed(!isInItem)
    }
}
