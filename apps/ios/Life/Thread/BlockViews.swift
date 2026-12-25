import LifeWire
import SwiftUI

/// What a block may do: only his words, never an act of its own.
struct BlockActions {
    /// What he taps goes to Life as his words. None on a past answer: once he has said more, its faces and offers are stale.
    var say: ((String) -> Bool)?
    /// The answer's questions as they stand, on any turn; none where nothing can answer them: they are not drawn.
    var questions: QuestionTurn?
}

/// A block's Copy, its lines one under another.
func copy(_ lines: [String], title: String = GlanceCopy.copy) -> some View {
    Button(title) { UIPasteboard.general.string = lines.joined(separator: "\n") }
}

/// A phrase is shown to someone: `RootView` fades the field and its top controls.
struct PhraseShown: PreferenceKey {
    static let defaultValue = false
    static func reduce(value: inout Bool, nextValue: () -> Bool) { value = value || nextValue() }
}
