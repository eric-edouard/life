import LifeConnector
import ServerAPI
import SwiftUI

/// Ask Life's field (`ask-strip-2026-11-22.md`, "Live dictation on nav v3"), inside `AskField`'s glass: one line (the +,
/// the words, the keys) that grows upward with the words, its foot row never moving; once he is in it or it holds words,
/// the words take their own full-width row over the + and the keys (as ChatGPT's and Claude's composers do). While he
/// dictates, the cross, the live words and the sound meter take the + and the words' places. Its dictation is the same
/// run as every field's (`FieldDictation`); its keys are Kit's rule (`Composer.keys`).
struct AskComposer<Plus: View>: View {
    let prompt: String
    @Binding var text: String
    var focused: FocusState<Bool>.Binding
    let keys: Composer.Keys
    let send: () -> Void
    let stop: () -> Void
    /// Whether a run is under way, for the edge's lights.
    @Binding var listening: Bool
    /// The + before the words, when this send takes files: beside them on one line, under them once he writes.
    let plus: Plus?
    /// Changes (e.g. a re-pair or draft edit closing) cancel any in-flight dictation and drop its captured caret.
    var resetKey = ""

    @State private var run = FieldDictation()
    /// His focus as the composer shows it: set in one animation on the keyboard's curve, so the glass, the words, the +
    /// and the thread's inset all reshape together, never the inner row alone inside a box that jumped.
    @State private var isFocusShown = false

    var body: some View {
        let dictation = run.dictation
        VStack(alignment: .leading, spacing: 0) {
            if let problem = dictation.problem {
                run.problemLine(problem) { run.fix(problem, text: text, focused: focused) }.appears()
            }
            if dictation.phase != .rest {
                words
                    .frame(maxWidth: .infinity, minHeight: 24, alignment: .leading)
                    .padding(.top, Metrics.Spacing.m)
                    .padding(.leading, wordsLeadingInset)
                    .padding(.trailing, Metrics.Spacing.m)
                    .transition(Motion.appears)
            }
            // One layout keeps every piece's identity, so a press on the microphone survives the change.
            ComposerLayout(isStacked: isStacked) {
                ZStack {
                    // The cross belongs to listening: the idle field is one capsule (the prototype's `idleField`).
                    if dictation.phase != .rest {
                        Button(action: run.cancel) {
                            Glyph(.close, size: 16).foregroundStyle(Palette.muted)
                                .frame(width: 36, height: Metrics.tapTarget).contentShape(.rect)
                        }
                        .buttonStyle(.plain)
                        .accessibilityLabel("Cancel dictation")
                        .transition(.opacity)
                    } else if let plus {
                        plus.transition(.opacity)
                    }
                }
                .padding(.vertical, Metrics.Spacing.xs)
                ZStack(alignment: .leading) {
                    if dictation.phase == .rest {
                        TextField(prompt, text: $text, selection: $run.selection, axis: .vertical).tint(Palette.fg)
                            .accessibilityLabel(prompt)
                            .focused(focused)
                            .lineLimit(isStacked ? 8 : 1)
                            .padding(.vertical, Metrics.Spacing.xs)
                            .frame(minHeight: 36, alignment: .center)
                    } else {
                        run.stream
                            .frame(minHeight: 36, alignment: .center)
                    }
                }
                // Stacked, the words sit right on the + row: no gap of their own below.
                .padding(.top, Metrics.Spacing.s)
                .padding(.bottom, isStacked ? 0 : Metrics.Spacing.s)
                .padding(.leading, isStacked ? wordsLeadingInset : 0)
                .padding(.trailing, isStacked ? Metrics.Spacing.m : 0)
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
            }
            .frame(minHeight: 52)
            .motion(Motion.keyboard, value: isStacked)
        }
        .dictating(
            run, text: $text, listens: false, focused: focused, listening: $listening, resetKey: resetKey, send: send
        )
        .onChange(of: focused.wrappedValue) { _, isFocused in
            Motion.animate(Motion.keyboard) { isFocusShown = isFocused }
        }
    }

    /// Words on their own row line up with the + below; with no +, the field's own leading inset holds them.
    private var wordsLeadingInset: CGFloat { plus != nil ? Metrics.Spacing.m : 0 }

    private var isStacked: Bool {
        Composer.isStacked(isDictating: run.dictation.phase != .rest, isFocused: isFocusShown, text: text)
    }

    /// While he dictates: his words with the live ones, up to 5 lines, the newest in sight; else the prompt.
    @ViewBuilder private var words: some View {
        if run.isLive {
            let (head, tail) = DictatedText.parts(in: text, at: run.keptCaret)
            run.liveWords(head: head, tail: tail).lineLimit(5).truncationMode(.head)
        } else if text.isEmpty {
            Text(prompt)
                .foregroundStyle(Palette.muted.opacity(0.45))
                .lineLimit(1)
        } else {
            Text(text).lineLimit(5).truncationMode(.head)
        }
    }
}

/// Stop, while Life works: one solid `fg` disc with a square in it, in the place of the keys.
private struct StopKey: View {
    let stop: () -> Void

    var body: some View {
        Button(action: stop) {
            Glyph(.stop, size: 14).foregroundStyle(Palette.on).frame(width: 36, height: 36)
                .background(Palette.fg, in: .circle)
                .frame(minWidth: Metrics.tapTarget, minHeight: Metrics.tapTarget)
                .contentShape(.rect)
        }
        .buttonStyle(.plain).accessibilityLabel("Stop")
    }
}

/// The composer's row, three pieces: before the words (the + or the cross), the words, the keys. In one line, centred;
/// stacked, the words fill the width on top and the other two sit under them at each end.
private struct ComposerLayout: Layout {
    var isStacked: Bool

    func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
        let width = proposal.width ?? 320
        let (lead, keys) = (subviews[0].sizeThatFits(.unspecified), subviews[2].sizeThatFits(.unspecified))
        let words = subviews[1].sizeThatFits(.init(width: wordsWidth(width, lead: lead, keys: keys), height: nil))
        let foot = max(lead.height, keys.height)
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
        } else {
            subviews[0].place(at: CGPoint(x: bounds.minX, y: bounds.midY), anchor: .leading, proposal: .unspecified)
            subviews[1].place(
                at: CGPoint(x: bounds.minX + lead.width, y: bounds.midY), anchor: .leading, proposal: words)
            subviews[2].place(at: CGPoint(x: bounds.maxX, y: bounds.midY), anchor: .trailing, proposal: .unspecified)
        }
    }

    private func wordsWidth(_ width: CGFloat, lead: CGSize, keys: CGSize) -> CGFloat {
        isStacked ? width : max(0, width - lead.width - keys.width)
    }
}
