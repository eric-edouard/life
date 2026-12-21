import LifeThreadState
import FieldDictation
import LifeUI
import SwiftUI
import UIKit

/// Ask Life's field (`ask-strip-2026-11-22.md`, "Live dictation on nav v3"), inside `AskField`'s glass: one line (the +,
/// the words, the keys) that grows upward with the words, its foot row never moving; once he is in it or it holds words,
/// the words take their own full-width row over the + and the keys (as ChatGPT's and Claude's composers do). While he
/// dictates, the cross replaces + and the sound meter fills the middle of the foot row. It uses the same run
/// as every field's (`FieldDictationRun`); its keys are Kit's rule (`Composer.keys`).
struct AskComposer<Plus: View>: View {
    let prompt: String
    /// Predicted follow-up prompt offered in place of `prompt` when empty and not dictating; Space fills it.
    var promptSuggestion: String?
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
    @Environment(\.displayScale) private var displayScale
    @Environment(\.dynamicTypeSize) private var dynamicTypeSize
    @State private var run = FieldDictationRun()

    private var offeredSuggestion: String? {
        Composer.offeredPromptSuggestion(promptSuggestion, text: text, canOffer: !isDictationShown)
    }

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
                        prompt: offeredSuggestion == nil
                            ? Text(prompt).foregroundStyle(Palette.fg.opacity(promptOpacity))
                            : Text(""),
                        axis: .vertical
                    )
                    .id(textFieldID)
                    .tint(Palette.fg)
                    .accessibilityLabel(
                        offeredSuggestion.map { "\($0), Space to use" } ?? prompt
                    )
                    .focused(focused)
                    .lineLimit(isStacked ? 1...8 : (dynamicTypeSize.isAccessibilitySize ? 1...2 : 1...1))
                    .fixedSize(horizontal: false, vertical: true)
                    .opacity(hidesTextField ? 0 : 1)
                    .motion(nil, value: hidesTextField)
                    .accessibilityHidden(hidesTextField)
                    .allowsHitTesting(!isDictationShown)
                    if let offered = offeredSuggestion, !isDictationShown {
                        PromptSuggestionPlaceholder(
                            suggestion: offered,
                            isStacked: isStacked,
                            opacity: promptOpacity,
                            colorScheme: colorScheme,
                            displayScale: displayScale
                        )
                        .allowsHitTesting(false)
                        .accessibilityHidden(true)
                    }
                    if showsDictationPreview {
                        DictationPreview(
                            draft: run.keptCaret?.text ?? "", words: dictation.preview,
                            tentative: dictation.tentative, isWriting: dictation.phase == .writing
                        )
                        .id(dictation.runStarted)
                        .transition(.asymmetric(insertion: Motion.replaces, removal: .opacity))
                    }
                }
                .padding(.vertical, Metrics.Spacing.xs)
                .frame(minHeight: Metrics.ratingMark, alignment: .center)
                // Stacked, the words sit on a calm top inset with no jump when typing starts; unfocused, they breathe off +.
                .padding(.top, isStacked ? Metrics.Spacing.m : Metrics.Spacing.s)
                .padding(.bottom, isStacked ? Metrics.Spacing.zero : Metrics.Spacing.s)
                .padding(
                    .leading, isStacked ? wordsLeadingInset : (plus != nil ? Metrics.Spacing.xs : Metrics.Spacing.zero)
                )
                .padding(.trailing, isStacked ? Metrics.Spacing.m : Metrics.Spacing.zero)
                .frame(maxWidth: .infinity, alignment: .leading)
                DictationKeys(
                    dictation: dictation, hasWords: keys == .send(isLit: true), send: { send(text) },
                    start: {
                        Motion.animate(Motion.keyboard) { isDictationShown = true }
                        run.start(text: text, focused: focused)
                    },
                    isCard: true,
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
        .onChange(of: dictation.problem) { _, problem in
            if problem != nil, dictation.phase == .rest { hideDictationAfterFinalWords() }
        }
        .onChange(of: focused.wrappedValue) { _, isFocused in
            Motion.animate(Motion.keyboard) { isFocusShown = isFocused }
            if isFocused, !text.isEmpty {
                run.selection = TextSelection(insertionPoint: text.endIndex)
            }
        }
        .onChange(of: text) { old, new in
            if let accepted = Composer.acceptingPromptSuggestion(
                old: old, new: new, suggestion: promptSuggestion, isDictating: isDictationShown
            ) {
                text = accepted
                run.selection = TextSelection(insertionPoint: accepted.endIndex)
                return
            }
            if old.isEmpty, new.count > 1 {
                run.selection = TextSelection(insertionPoint: new.endIndex)
            }
        }
    }

    // Keep both keys in the same slot. Inserting a new key while the bar changes height
    // would start it at the previous top edge, briefly on top of the words.
    private var leadingKey: some View {
        let isActive = isDictationShown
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
            Motion.animate(Motion.keyboard) { isDictationShown = false }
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

/// Predicted follow-up placeholder with an inline outlined `"Space to use"` pill (mirroring T3 mobile's
/// `composerHintPill`). Single-line truncated while unfocused so the bar never jumps in height; up to 4 lines stacked.
private struct PromptSuggestionPlaceholder: View {
    private static let stackedLines: Int = 4
    private static let accessibilityLines: Int = 2

    let suggestion: String
    let isStacked: Bool
    let opacity: Double
    let colorScheme: ColorScheme
    let displayScale: CGFloat

    var body: some View {
        let ink = Palette.fg.opacity(opacity)
        let pill = Self.hintPill(
            text: "Space to use",
            color: UIColor(Palette.fg).resolvedColor(
                with: UITraitCollection(userInterfaceStyle: colorScheme == .dark ? .dark : .light)
            ).withAlphaComponent(opacity),
            scale: displayScale
        )
        let pillText =
            pill.cgImage.map {
                Text(Image(decorative: $0, scale: max(displayScale, 1)))
                    .baselineOffset(-((pill.size.height - UIFont.preferredFont(forTextStyle: .body).capHeight) / 2))
            } ?? Text("")
        Text("\(Text(suggestion).foregroundStyle(ink))\u{2002}\(pillText)")
            .accessibleLineLimit(
                isStacked ? Self.stackedLines : 1,
                accessibility: isStacked ? Self.stackedLines : Self.accessibilityLines
            )
            .truncationMode(.tail)
            .fixedSize(horizontal: false, vertical: true)
            .frame(maxWidth: .infinity, alignment: .leading)
    }

    private struct PillCacheKey: Hashable {
        let text: String
        let red: Int
        let green: Int
        let blue: Int
        let alpha: Int
        let scale: CGFloat
        let pointSize: CGFloat
    }

    @MainActor private static var pillCache: [PillCacheKey: UIImage] = [:]

    private static func hintPill(text: String, color: UIColor, scale: CGFloat) -> UIImage {
        let baseFont = UIFont.preferredFont(forTextStyle: .body)
        var red: CGFloat = 0, green: CGFloat = 0, blue: CGFloat = 0, alpha: CGFloat = 0
        color.getRed(&red, green: &green, blue: &blue, alpha: &alpha)
        let key = PillCacheKey(
            text: text,
            red: Int((red * 255).rounded()),
            green: Int((green * 255).rounded()),
            blue: Int((blue * 255).rounded()),
            alpha: Int((alpha * 255).rounded()),
            scale: max(scale, 1),
            pointSize: baseFont.pointSize
        )
        if let cached = pillCache[key] { return cached }
        let pillFont = baseFont.withSize(round(baseFont.pointSize * 0.8))
        let label = NSAttributedString(
            string: text,
            attributes: [.font: pillFont, .foregroundColor: color]
        )
        let textSize = label.size()
        let padding = CGSize(width: 7, height: 1)
        let size = CGSize(
            width: ceil(textSize.width) + 2 * padding.width,
            height: ceil(textSize.height) + 2 * padding.height
        )
        let format = UIGraphicsImageRendererFormat()
        format.scale = key.scale
        let image = UIGraphicsImageRenderer(size: size, format: format).image { _ in
            let rect = CGRect(origin: .zero, size: size).insetBy(dx: 0.5, dy: 0.5)
            let outline = UIBezierPath(roundedRect: rect, cornerRadius: size.height / 2)
            color.withAlphaComponent(0.4).setStroke()
            outline.stroke()
            label.draw(at: CGPoint(x: padding.width, y: padding.height))
        }
        let baselineOffset = (size.height - baseFont.capHeight) / 2
        let result = image.withBaselineOffset(fromBottom: baselineOffset)
        pillCache[key] = result
        return result
    }
}
