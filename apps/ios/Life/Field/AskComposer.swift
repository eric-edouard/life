import LifeThreadState
import FieldDictation
import LifeUI
import SwiftUI

/// Ask Life's field (`ask-strip-2026-11-22.md`, "Live dictation on nav v3"), inside `AskField`'s glass: one line (the +,
/// the words, the keys) that grows upward with the words, its foot row never moving; once he is in it or it holds words,
/// the words take their own full-width row over the + and the keys (as ChatGPT's and Claude's composers do). While he
/// dictates, the cross takes the +'s place, the sound meter the empty middle of the foot row, and the live words fade in
/// over the field where its words stand: nothing is added or removed, so nothing shifts. Its dictation is the same run
/// as every field's (`FieldDictationRun`); its keys are Kit's rule (`Composer.keys`).
struct AskComposer<Plus: View>: View {
    let prompt: String
    @Binding var text: String
    var focused: FocusState<Bool>.Binding
    let keys: Composer.Keys
    let send: () -> Void
    let stop: () -> Void
    /// The + before the words, when this send takes files: beside them on one line, under them once he writes.
    let plus: Plus?
    /// Changes (e.g. a re-pair or draft edit closing) cancel any in-flight dictation and drop its captured caret.
    var resetKey = ""

    @State private var run = FieldDictationRun()
    /// His focus as the composer shows it: set in one animation on the keyboard's curve, so the glass, the words, the +
    /// and the thread's inset all reshape together, never the inner row alone inside a box that jumped.
    @State private var isFocusShown = false
    /// Whether he dictates, as the composer shows it: set in one animation too, so on the microphone and on its end the
    /// glass and every piece in it move together.
    @State private var isDictationShown = false

    var body: some View {
        let dictation = run.dictation
        VStack(alignment: .leading, spacing: Metrics.Spacing.zero) {
            if let problem = dictation.problem {
                run.problemLine(problem) { run.fix(problem, text: text, focused: focused) }.appears()
            }
            // One layout keeps every piece's identity, so a press on the microphone survives the change.
            ComposerLayout(isStacked: isStacked) {
                ZStack {
                    // The cross belongs to listening: the idle field is one capsule (the prototype's `idleField`).
                    if isDictationShown {
                        Button(action: run.cancel) {
                            Glyph(.close, size: 16).foregroundStyle(Palette.muted)
                                .frame(width: Metrics.ratingMark, height: Metrics.tapTarget).contentShape(.rect)
                        }
                        .buttonStyle(.plain)
                        .accessibilityLabel(GlanceCopy.cancelDictation)
                        .transition(.opacity)
                    } else if let plus {
                        plus.transition(.opacity)
                    }
                }
                .padding(.vertical, Metrics.Spacing.xs)
                // The field never leaves, so its placeholder and caret glide with the layout; the live words fade in
                // over it in the same place.
                ZStack(alignment: .topLeading) {
                    TextField(prompt, text: $text, selection: $run.selection, axis: .vertical).tint(Palette.fg)
                        .accessibilityLabel(prompt)
                        .focused(focused)
                        .lineLimit(isStacked ? 8 : 1)
                        .padding(.vertical, Metrics.Spacing.xs)
                        .frame(minHeight: Metrics.ratingMark, alignment: .center)
                        .opacity(run.isLive ? 0 : 1)
                        .allowsHitTesting(!isDictationShown)
                    if run.isLive {
                        let (head, tail) = DictatedText.parts(in: text, at: run.keptCaret)
                        run.liveWords(head: head, tail: tail).lineLimit(8).truncationMode(.head)
                            .padding(.vertical, Metrics.Spacing.xs)
                            .frame(minHeight: Metrics.ratingMark, alignment: .center)
                            .transition(.opacity)
                    }
                }
                // Stacked, the words sit right on the + row: no gap of their own below.
                .padding(.top, Metrics.Spacing.s)
                .padding(.bottom, isStacked ? Metrics.Spacing.zero : Metrics.Spacing.s)
                .padding(.leading, isStacked ? wordsLeadingInset : Metrics.Spacing.zero)
                .padding(.trailing, isStacked ? Metrics.Spacing.m : Metrics.Spacing.zero)
                .frame(maxWidth: .infinity, alignment: .leading)
                // Stop and the keys trade places as a scale and fade in the same spot, as the Back button does.
                ZStack {
                    switch keys {
                    case .stop:
                        StopKey(stop: stop).transition(.scale.combined(with: .opacity))
                    case .send(let isLit):
                        run.keys(hasWords: isLit, send: send) { run.start(text: text, focused: focused) }
                            .transition(.scale.combined(with: .opacity))
                    }
                }
                .motion(Motion.standard, value: keys == .stop)
                .padding(.vertical, Metrics.Spacing.xs)
                // The sound meter, in the foot row between the cross and the keys: always there, seen while he talks.
                run.stream
                    .padding(.horizontal, Metrics.Spacing.s)
                    .opacity(isDictationShown ? 1 : 0)
                    .allowsHitTesting(false)
            }
            .frame(minHeight: Metrics.Chat.rowFace)
            .motion(Motion.keyboard, value: isStacked)
        }
        .dictating(
            run, text: $text, listens: false, focused: focused, resetKey: resetKey, send: send
        )
        .onChange(of: focused.wrappedValue) { _, isFocused in
            Motion.animate(Motion.keyboard) { isFocusShown = isFocused }
        }
        .onChange(of: dictation.phase != .rest) { _, isDictating in
            Motion.animate(Motion.keyboard) { isDictationShown = isDictating }
        }
    }

    /// Words on their own row line up with the + below; with no +, the field's own leading inset holds them.
    private var wordsLeadingInset: CGFloat { plus != nil ? Metrics.Spacing.m : 0 }

    private var isStacked: Bool {
        Composer.isStacked(isDictating: isDictationShown, isFocused: isFocusShown, text: text)
    }
}

/// Stop, while Life works: one solid `fg` disc with a square in it, in the place of the keys.
private struct StopKey: View {
    let stop: () -> Void

    var body: some View {
        Button(action: stop) {
            Glyph(.stop, size: 14).foregroundStyle(Palette.on).frame(
                width: Metrics.ratingMark, height: Metrics.ratingMark
            )
            .background(Palette.fg, in: .circle)
            .frame(minWidth: Metrics.tapTarget, minHeight: Metrics.tapTarget)
            .contentShape(.rect)
        }
        .buttonStyle(.plain).accessibilityLabel(GlanceCopy.stop)
    }
}

/// The composer's row, four pieces: before the words (the + or the cross), the words, the keys, and the sound meter
/// between the first and the keys. In one line, centred; stacked, the words fill the width on top and the others sit
/// under them.
private struct ComposerLayout: Layout {
    var isStacked: Bool

    func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
        let width = proposal.width ?? 320
        let (lead, keys) = (subviews[0].sizeThatFits(.unspecified), subviews[2].sizeThatFits(.unspecified))
        let words = subviews[1].sizeThatFits(.init(width: wordsWidth(width, lead: lead, keys: keys), height: nil))
        let foot = max(lead.height, keys.height, subviews[3].sizeThatFits(.unspecified).height)
        return CGSize(width: width, height: isStacked ? words.height + foot : max(words.height, foot))
    }

    func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) {
        let (lead, keys) = (subviews[0].sizeThatFits(.unspecified), subviews[2].sizeThatFits(.unspecified))
        let words = ProposedViewSize(width: wordsWidth(bounds.width, lead: lead, keys: keys), height: nil)
        if isStacked {
            subviews[1].place(at: bounds.origin, proposal: words)
            subviews[0].place(
                at: CGPoint(x: bounds.minX, y: bounds.maxY), anchor: .bottomLeading, proposal: .unspecified)
            subviews[2].place(
                at: CGPoint(x: bounds.maxX, y: bounds.maxY), anchor: .bottomTrailing, proposal: .unspecified)
            let foot = max(lead.height, keys.height)
            subviews[3].place(
                at: CGPoint(x: bounds.minX + lead.width, y: bounds.maxY - foot / 2), anchor: .leading,
                proposal: .init(width: max(0, bounds.width - lead.width - keys.width), height: nil))
        } else {
            subviews[0].place(at: CGPoint(x: bounds.minX, y: bounds.midY), anchor: .leading, proposal: .unspecified)
            subviews[1].place(
                at: CGPoint(x: bounds.minX + lead.width, y: bounds.midY), anchor: .leading, proposal: words)
            subviews[2].place(at: CGPoint(x: bounds.maxX, y: bounds.midY), anchor: .trailing, proposal: .unspecified)
            subviews[3].place(
                at: CGPoint(x: bounds.minX + lead.width, y: bounds.midY), anchor: .leading,
                proposal: .init(width: max(0, bounds.width - lead.width - keys.width), height: nil))
        }
    }

    private func wordsWidth(_ width: CGFloat, lead: CGSize, keys: CGSize) -> CGFloat {
        isStacked ? width : max(0, width - lead.width - keys.width)
    }
}
