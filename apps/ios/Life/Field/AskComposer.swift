import LifeThreadState
import FieldDictation
import LifeUI
import SwiftUI

/// Ask Life's field (`ask-strip-2026-11-22.md`, "Live dictation on nav v3"), inside `AskField`'s glass: one line (the +,
/// the words, the keys) that grows upward with the words, its foot row never moving; once he is in it or it holds words,
/// the words take their own full-width row over the + and the keys (as ChatGPT's and Claude's composers do). While he
/// dictates, the cross replaces + and the sound meter fills the middle of the foot row. It uses the same run
/// as every field's (`FieldDictationRun`); its keys are Kit's rule (`Composer.keys`).
struct AskComposer<Plus: View>: View {
    let prompt: String
    @Binding var text: String
    var focused: FocusState<Bool>.Binding
    let keys: Composer.Keys
    let send: (String) -> Void
    let stop: () -> Void
    /// The + before the words, when this send takes files: beside them on one line, under them once he writes.
    let plus: Plus?
    /// Changes (e.g. a re-pair or draft edit closing) cancel any in-flight dictation and drop its captured caret.
    var resetKey = ""
    /// Stable destination key for crash-safe recovery (Ask Life, overlay, draft edit, or a specific chat).
    var recoveryTarget: String = "composer:thread"
    /// Isolates the underlying text field when entering or leaving draft-edit mode so draft text never bleeds back.
    internal var textFieldID: String = "composer"

    var beganComposing: (() -> Void)?

    @Environment(\.colorScheme) private var colorScheme
    @Environment(\.dynamicTypeSize) private var dynamicTypeSize
    @State private var run = FieldDictationRun()

    /// The placeholder's ink: darker in light, where the bars' clear glass lets text behind it show through.
    private var promptOpacity: Double {
        colorScheme == .light ? Metrics.Opacity.promptLight : Metrics.Opacity.pending
    }
    /// His focus as the composer shows it: set in one animation on the keyboard's curve, so the glass, the words, the +
    /// and the thread's inset all reshape together, never the inner row alone inside a box that jumped.
    @State private var isFocusShown = false
    @State private var isDictationShown = false

    var body: some View {
        let dictation = run.dictation
        VStack(alignment: .leading, spacing: Metrics.Spacing.zero) {
            if let problem = dictation.problem {
                run.problemLine(problem) { run.fix(problem, text: text, focused: focused) }.appears()
            }
            // One layout keeps every piece's identity, so a press on the microphone survives the change.
            ComposerLayout(isStacked: isStacked) {
                leadingKey.padding(.vertical, Metrics.Spacing.xs)
                // Keep the editor mounted, with only the visible surface accepting touches.
                ZStack(alignment: .topLeading) {
                    TextField(
                        "", text: $text, selection: $run.selection,
                        prompt: Text(prompt).foregroundStyle(Palette.fg.opacity(promptOpacity)),
                        axis: .vertical
                    )
                    .id(textFieldID)
                    .tint(Palette.fg)
                    .accessibilityLabel(prompt)
                    .focused(focused)
                    .lineLimit(isStacked ? 1...8 : (dynamicTypeSize.isAccessibilitySize ? 1...2 : 1...1))
                    .fixedSize(horizontal: false, vertical: true)
                    .opacity(hidesTextField ? 0 : 1)
                    .motion(nil, value: hidesTextField)
                    .accessibilityHidden(hidesTextField)
                    .allowsHitTesting(!isDictationShown)
                    if showsDictationPreview {
                        DictationPreview(
                            draft: run.keptCaret?.text ?? "", words: dictation.preview,
                            isWriting: dictation.phase == .writing
                        )
                        .id(dictation.runStarted)
                        .transition(.asymmetric(insertion: Motion.replaces, removal: .identity))
                    }
                }
                .padding(.vertical, Metrics.Spacing.xs)
                .frame(minHeight: Metrics.ratingMark, alignment: .center)
                // Stacked, the words sit right on the + row: no gap of their own below.
                .padding(.top, isStacked && text.isEmpty ? Metrics.Spacing.xs : Metrics.Spacing.s)
                .padding(.bottom, isStacked ? Metrics.Spacing.zero : Metrics.Spacing.s)
                .padding(.leading, isStacked ? wordsLeadingInset : Metrics.Spacing.zero)
                .padding(.trailing, isStacked ? Metrics.Spacing.m : Metrics.Spacing.zero)
                .frame(maxWidth: .infinity, alignment: .leading)
                DictationKeys(
                    dictation: dictation, hasWords: keys == .send(isLit: true), send: { send(text) },
                    start: { run.start(text: text, focused: focused) }, isCard: true,
                    stop: keys == .stop ? stop : nil
                )
                .padding(.vertical, Metrics.Spacing.xs)
                // The sound meter, in the foot row between the cross and the keys: always there, seen while he talks.
                run.stream
                    .padding(.horizontal, Metrics.Spacing.s)
                    .opacity(isDictationShown ? (dictation.phase == .writing ? Metrics.Opacity.earlier : 1) : 0)
                    .allowsHitTesting(false)
            }
            .frame(minHeight: Metrics.Chat.rowFace)
            .motion(Motion.keyboard, value: isStacked)
        }
        .modifier(
            Dictating(
                run: run, text: $text, listens: false, focused: focused, resetKey: resetKey,
                recoveryTarget: recoveryTarget, target: .composer, send: send)
        )
        .onChange(
            of: Composer.isComposing(isDictating: dictation.phase != .rest, isFocused: focused.wrappedValue, text: text)
        ) { _, active in
            if active { beganComposing?() }
        }
        .onChange(of: dictation.phase != .rest) { _, isActive in
            if isActive {
                Motion.animate(Motion.keyboard) { isDictationShown = true }
            } else {
                hideDictationAfterFinalWords()
            }
        }
        .onChange(of: focused.wrappedValue) { _, isFocused in
            Motion.animate(Motion.keyboard) { isFocusShown = isFocused }
            if isFocused, !text.isEmpty {
                run.selection = TextSelection(insertionPoint: text.endIndex)
            }
        }
        .onChange(of: text) { old, new in
            if old.isEmpty, new.count > 1 {
                run.selection = TextSelection(insertionPoint: new.endIndex)
            }
        }
    }

    // Keep both keys in the same slot. Inserting a new key while the bar changes height
    // would start it at the previous top edge, briefly on top of the words.
    private var leadingKey: some View {
        let isActive = run.dictation.phase != .rest
        return ZStack {
            if let plus {
                plus
                    .opacity(isActive ? 0 : 1)
                    .allowsHitTesting(!isActive)
                    .accessibilityHidden(isActive)
            }
            Button(action: run.cancel) {
                Glyph(.close, size: 16).foregroundStyle(Palette.muted)
                    .frame(width: Metrics.tapTarget, height: Metrics.tapTarget).contentShape(.rect)
            }
            .buttonStyle(.plain)
            .accessibilityLabel(GlanceCopy.cancelDictation)
            .opacity(isActive ? 1 : 0)
            .allowsHitTesting(isActive)
            .accessibilityHidden(!isActive)
        }
        .frame(width: plus == nil && !isDictationShown ? 0 : Metrics.tapTarget)
    }

    /// Words on their own row line up with the + below; with no +, the field's own leading inset holds them.
    private var wordsLeadingInset: CGFloat { plus != nil ? Metrics.Spacing.m : 0 }

    private var showsDictationPreview: Bool {
        isDictationShown && run.dictation.hasLivePreview
    }

    private var hidesTextField: Bool {
        showsDictationPreview || (isDictationShown && text.isEmpty)
    }

    private var isStacked: Bool {
        Composer.isStacked(showsDictationPreview: showsDictationPreview, isFocused: isFocusShown, text: text)
    }

    /// Lets Dictating insert the final words before exposing the editor. Otherwise it briefly lays out empty and pulls
    /// the controls up through the last line.
    private func hideDictationAfterFinalWords() {
        Task { @MainActor in
            guard run.dictation.phase == .rest else { return }
            isDictationShown = false
        }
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
        // A single placement and anchor per control. Switching anchors while the glass expands
        // sends the previous microphone and + up into the preview for a few frames.
        let foot = max(lead.height, keys.height)
        let middle = isStacked ? bounds.maxY - foot / 2 : bounds.midY
        subviews[0].place(at: CGPoint(x: bounds.minX, y: middle), anchor: .leading, proposal: .unspecified)
        subviews[2].place(at: CGPoint(x: bounds.maxX, y: middle), anchor: .trailing, proposal: .unspecified)
        subviews[3].place(
            at: CGPoint(x: bounds.minX + lead.width, y: middle), anchor: .leading,
            proposal: .init(width: max(0, bounds.width - lead.width - keys.width), height: nil))
        if isStacked {
            subviews[1].place(at: bounds.origin, proposal: words)
        } else {
            subviews[1].place(
                at: CGPoint(x: bounds.minX + lead.width, y: bounds.midY), anchor: .leading, proposal: words)
        }
    }

    private func wordsWidth(_ width: CGFloat, lead: CGSize, keys: CGSize) -> CGFloat {
        isStacked ? width : max(0, width - lead.width - keys.width)
    }
}
