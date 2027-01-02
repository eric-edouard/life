import Glance
import LifeOnboarding
import LifeThreadState
import LifeTransport
import FieldDictation
import LifeUI
import LifeWire
import SwiftUI
import UIKit

/// Active pendant wake-word session shown inside the composer pill while listening or confirming.
struct PendantComposer {
    /// One square for its mark and the spinner that takes its place.
    static let mark: CGFloat = 16

    let ask: SpokenAskState
    let send: () -> Void
    let cancel: () -> Void
}

/// Ask Life's field (`ask-strip-2026-11-22.md`, "Live dictation on nav v3"), inside `AskField`'s glass: one line (the +,
/// the words, the keys) that grows upward with the words, its foot row never moving; once he is in it or it holds words,
/// the words take their own full-width row over the + and the keys (as ChatGPT's and Claude's composers do). While he
/// dictates, the cross replaces + and the sound meter fills the middle of the foot row. It uses the same run
/// as every field's (`FieldDictationRun`); its keys are Kit's rule (`Composer.keys`).
struct AskComposer<Plus: View>: View {
    let prompt: String
    /// `prompt` as VoiceOver says it, when it needs more words.
    var spokenPrompt: String?
    /// Predicted follow-up prompt offered in place of `prompt` when empty and not dictating; Space fills it.
    var promptSuggestion: String?
    /// Active pendant wake-word request shown inside the composer pill while listening or confirming.
    var pendant: PendantComposer? = nil
    /// Dismissible pendant/wake notice shown inside `ComposerErrorCard` (replaces the old fake thread bubble).
    var pendantNotice: PendantNotice? = nil
    @Binding var text: String
    var focused: FocusState<Bool>.Binding
    let keys: Composer.Keys
    let send: (String, MainSessionRequest.Input) -> Void
    /// Optional long-press Queue handler while the main session is working.
    var onQueue: ((String, MainSessionRequest.Input) -> Void)? = nil
    let stop: () -> Void
    /// The + before the words, when this send takes files: beside them on one line, under them once he writes.
    let plus: Plus?
    /// A merged chat's network, on Send; nil everywhere else.
    var network: ComposerNetwork?
    /// What a chat's field holds in Send's slot while empty; nil everywhere else.
    var sparkle: ComposerSparkle?
    /// Live voice on Life's own thread field; nil everywhere else.
    var liveVoice: ComposerLiveVoice? = nil
    /// Live voice problem (mic refused or ended with a message) shown once in `ComposerErrorCard`.
    var liveVoiceProblem: LiveVoiceSession.Problem? = nil
    var dismissLiveVoiceProblem: () -> Void = {}
    /// A translated chat's switch, before the microphone; nil everywhere else.
    var translation: ComposerTranslation?
    var act = SendKey.Act.send
    /// The network his message goes on, Send's colour; nil: Life's own.
    var look: ChatLook?
    /// A tab's search: always one row, so the field stands still, and Return searches instead of adding a line.
    var isSearch = false
    /// Changes (e.g. a re-pair or draft edit closing) cancel any in-flight dictation and drop its captured caret.
    var resetKey = ""
    /// Stable destination key for crash-safe recovery; nil disables on-disk recovery (e.g. side chat).
    var recoveryTarget: String? = "composer:thread"
    /// Isolates the underlying text field when entering or leaving draft-edit mode so draft text never bleeds back.
    internal var textFieldID: String = "composer"

    var beganComposing: (() -> Void)?
    /// Set once to start listening with no tap, as soon as the app is in front; taken back here.
    var startsTalking: Binding<Bool>?
    /// Shared dictation owner (e.g. Life's root + pushed Matter pages); nil keeps a private per-field run (chats).
    var heldRun: FieldDictationRun?
    /// What Send stands for here (`Dictating.sendStake`); nil: the field's one destination.
    var sendStake: (@MainActor () -> String?)?
    /// A dictation began here, or is over with its words in the field.
    var onDictating: ((Bool) -> Void)?
    /// True while attachments are present in the tray (even while uploading) so Send stays mounted in place.
    var hasAttachments = false
    /// A `FieldBar` stands over the words: they line up with its own and sit right under it.
    var isUnderBar = false

    @Environment(\.scenePhase) private var scenePhase
    @Environment(\.colorScheme) private var colorScheme
    @Environment(\.displayScale) private var displayScale
    @Environment(\.dynamicTypeSize) private var dynamicTypeSize
    @Environment(\.isTopLayer) private var isTopLayer
    @State private var ownRun = FieldDictationRun()
    @FocusState private var inactiveFocus: Bool
    private var run: FieldDictationRun { heldRun ?? ownRun }
    /// Only the active top-layer composer binds a shared `@FocusState`, so hidden pushed-under composers never
    /// fight over the same focus binding.
    private var activeFocus: FocusState<Bool>.Binding {
        heldRun != nil && !isTopLayer ? $inactiveFocus : focused
    }

    private var offeredSuggestion: String? {
        Composer.offeredPromptSuggestion(promptSuggestion, text: text, canOffer: !isDictationShown)
    }

    /// The placeholder's ink: darker in light, where the bars' clear glass lets text behind it show through.
    private var promptOpacity: Double { colorScheme.composerPromptOpacity }
    @State private var isDictationShown = false

    /// Single unified animation key for every layout & visibility change inside `AskComposer`.
    private struct ComposerMotionState: Equatable {
        let isStacked: Bool
        let isDictationShown: Bool
        let isPendantActive: Bool
        let hidesTextField: Bool
        let hasProblem: Bool
        let pendantNoticeID: UUID?
        let liveVoiceProblem: LiveVoiceSession.Problem?
    }

    var body: some View {
        let dictation = run.dictation
        let motionState = ComposerMotionState(
            isStacked: isStacked,
            isDictationShown: isDictationShown,
            isPendantActive: isPendantActive,
            hidesTextField: hidesTextField,
            hasProblem: dictation.problem != nil,
            pendantNoticeID: pendantNotice?.id,
            liveVoiceProblem: liveVoiceProblem
        )
        VStack(alignment: .leading, spacing: Metrics.Spacing.zero) {
            if let problem = dictation.problem {
                ComposerErrorCard {
                    run.problemLine(problem) {
                        run.fix(problem, text: text, isFocused: focused.wrappedValue)
                    }
                }
                .transition(.opacity.combined(with: .scale(scale: 0.96, anchor: .bottom)))
            } else if let pendantNotice {
                ComposerErrorCard {
                    PendantNoticeLine(notice: pendantNotice)
                }
                .transition(.opacity.combined(with: .scale(scale: 0.96, anchor: .bottom)))
            } else if let liveVoiceProblem {
                liveVoiceProblemCard(liveVoiceProblem)
            }
            // One layout keeps every piece's identity, so a press on the microphone survives the change.
            ComposerLayout(
                stackProgress: isStacked ? 1 : 0, topRoom: isUnderBar ? Metrics.Spacing.zero : Metrics.Spacing.m
            ) {
                leadingKey
                    .padding(.vertical, Metrics.Spacing.xs)
                    .opacity(isPendantActive ? 0 : 1)
                    .allowsHitTesting(!isPendantActive)
                // Keep the editor mounted, with only the visible surface accepting touches.
                ZStack(alignment: isStacked ? .topLeading : .leading) {
                    TextField(
                        "", text: $text, selection: run.selectionBinding,
                        prompt: offeredSuggestion == nil && !isPendantActive
                            ? Text(prompt).foregroundStyle(Palette.fg.opacity(promptOpacity))
                            : Text(""),
                        axis: isSearch ? .horizontal : .vertical
                    )
                    .composerReturn(isSearch: isSearch) {
                        guard keys == .send(isLit: true), !isDictationShown, !isPendantActive else { return }
                        submit(text)
                    }
                    .submitLabel(isSearch ? .search : .return)
                    .onSubmit { if isSearch { submit(text) } }
                    .contentTransition(.identity)
                    .id(textFieldID)
                    .transition(.identity)
                    .tint(Palette.fg)
                    .accessibilityLabel(
                        offeredSuggestion.map { "\($0), Space to use" } ?? spokenPrompt ?? prompt
                    )
                    .focused(activeFocus)
                    .lineLimit(
                        isStacked
                            ? Composer.stackedLineRange
                            : (dynamicTypeSize.isAccessibilitySize
                                ? Composer.accessibilityLineRange
                                : Composer.inlineLineRange)
                    )
                    .shows(landed: run.landedWords, in: text, lines: Composer.stackedLineRange.upperBound)
                    .opacity(hidesTextField ? 0.001 : 1)
                    .accessibilityHidden(hidesTextField)
                    // Never set `.allowsHitTesting(false)` on `TextField`: in UIKit, `isUserInteractionEnabled = false`
                    // on a first-responder `UITextView` immediately resigns first responder and dismisses the keyboard.
                    // Shield taps with a zero-layout-impact overlay while dictating/pendant instead.
                    .overlay {
                        if isDictationShown || isPendantActive {
                            Color.clear.contentShape(.rect)
                        }
                    }
                    if let offered = offeredSuggestion, !isDictationShown, !isPendantActive {
                        PromptSuggestionPlaceholder(
                            suggestion: offered,
                            isStacked: isStacked,
                            opacity: promptOpacity,
                            colorScheme: colorScheme,
                            displayScale: displayScale
                        )
                        .allowsHitTesting(false)
                        .accessibilityHidden(true)
                        .transition(.opacity)
                    }
                    if showsPreview {
                        DictationPreview(
                            draft: run.keptCaret?.text ?? "", words: dictation.preview,
                            isWriting: dictation.phase == .writing,
                            maximumLines: isStacked
                                ? Composer.stackedPreviewLines
                                : (dynamicTypeSize.isAccessibilitySize
                                    ? Composer.accessibilityLineRange.upperBound
                                    : Composer.inlineLineRange.upperBound)
                        )
                        .id(dictation.runStarted)
                        .transition(.asymmetric(insertion: Motion.fade, removal: .identity))
                    } else if isPendantActive, let pendant {
                        let shown = HeyLifePresentation(pendant.ask)
                        DictationPreview(
                            draft: "", words: shown.words ?? "",
                            isWriting: shown.glyph == .transcribing,
                            placeholderText: "Hey Life…"
                        )
                        .id(pendant.ask.id)
                        .transition(.asymmetric(insertion: Motion.fade, removal: .identity))
                    }
                }
                .padding(.vertical, Metrics.Spacing.xs)
                .frame(minHeight: Metrics.ratingMark, alignment: .center)
                // Keep the text centered until the layout actually lifts it. Switching to
                // top-only padding at focus used to drop the words before the first frame.
                .padding(.vertical, isStacked ? Metrics.Spacing.m / 2 : Metrics.Spacing.s)
                .padding(
                    .leading,
                    isStacked
                        ? wordsLeadingInset
                        : (plus != nil ? Metrics.Spacing.xs : wordsLeadingInset)
                )
                .padding(.trailing, isStacked ? Metrics.Spacing.m : Metrics.Spacing.s)
                .frame(maxWidth: .infinity, alignment: .leading)
                .background {
                    // Make the entire padded text area tappable to focus while unfocused, without attaching any
                    // gesture while focused so native text selection handles drag unobstructed.
                    if !focused.wrappedValue, !isDictationShown, !isPendantActive {
                        Color.clear
                            .padding(.trailing, isStacked ? 0 : Metrics.Spacing.s)
                            .contentShape(.rect)
                            .onTapGesture { focused.wrappedValue = true }
                    }
                }
                ZStack(alignment: .trailing) {
                    if isPendantActive, let pendant {
                        pendantKeys(pendant, dictation: dictation)
                            .transition(.opacity)
                    } else {
                        HStack(spacing: Metrics.Spacing.zero) {
                            if let translation { TranslateKey(translation: translation).transition(.opacity) }
                            DictationKeys(
                                dictation: dictation, hasWords: keys == .send(isLit: true), send: { submit(text) },
                                start: startDictation,
                                isCard: true,
                                isDictating: isDictationShown,
                                stop: keys == .stop ? stop : nil,
                                sparkle: sparkle, liveVoice: liveVoice, act: act, look: look, network: network,
                                onQueue: onQueue.map { queue in
                                    {
                                        let input: MainSessionRequest.Input = run.hasDictatedText ? .dictated : .typed
                                        run.clearDictated()
                                        queue(text, input)
                                    }
                                },
                                clear: !text.isEmpty && !isDictationShown
                                    ? {
                                        Haptics.play(.light)
                                        text = ""
                                        run.clearDictated()
                                    } : nil,
                                clearMark: isSearch ? .close : .trash,
                                hasAttachments: hasAttachments,
                                hasLeadingNeighbor: translation != nil
                            )
                        }
                        .transition(.opacity)
                    }
                }
                .padding(.vertical, Metrics.Spacing.xs)
                .zIndex(1)
                // Middle of the foot row: pendant listening mark + status while wake-word is active, else sound meter.
                ZStack(alignment: .leading) {
                    if !isPendantActive, isDictationShown {
                        run.stream
                            .padding(.horizontal, Metrics.Spacing.s)
                            .opacity(dictation.phase == .writing ? Metrics.Opacity.earlier : 1)
                            .allowsHitTesting(false)
                            .transition(.opacity)
                    } else if !isPendantActive {
                        Color.clear
                            .frame(height: Metrics.waveform)
                            .allowsHitTesting(false)
                    }
                    if isPendantActive, let pendant {
                        let shown = HeyLifePresentation(pendant.ask)
                        HStack(spacing: Metrics.Spacing.s) {
                            // One square for both marks, so the swap moves nothing.
                            ZStack {
                                if shown.glyph == .transcribing {
                                    Spinner(size: .small)
                                        .foregroundStyle(Palette.muted)
                                        .transition(.opacity)
                                } else {
                                    HeyLifeMark(shown, size: PendantComposer.mark)
                                        .transition(.opacity)
                                }
                            }
                            .frame(width: PendantComposer.mark, height: PendantComposer.mark)
                            .animation(Motion.standard, value: shown.glyph)
                            Text(pendantStatusText(shown))
                                // The old words fade out in place as the new fade in: opacity alone, under Reduce Motion too.
                                .contentTransition(.opacity)
                                .animation(Motion.standard, value: pendantStatusText(shown))
                                .font(.line)
                                .foregroundStyle(Palette.muted)
                                // Why his words wait for his tap is read whole.
                                .accessibleLineLimit(shown.glyph == .ended ? 3 : 1)
                                .truncationMode(.tail)
                        }
                        .padding(.leading, wordsLeadingInset)
                        .padding(.trailing, Metrics.Spacing.xs)
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .transition(.opacity)
                        .allowsHitTesting(false)
                    }
                }
            }
            .frame(minHeight: Metrics.Chat.rowFace)
        }
        .motion(Motion.keyboardRoom, value: motionState)
        .modifier(
            Dictating(
                run: run, text: $text, listens: false, focused: focused, resetKey: resetKey,
                recoveryTarget: recoveryTarget, target: .composer, send: submit,
                isSharedRun: heldRun != nil, sendStake: sendStake)
        )
        .onChange(of: startsTalking?.wrappedValue == true && scenePhase == .active, initial: true) { _, isAsked in
            guard isAsked else { return }
            startsTalking?.wrappedValue = false
            if dictation.phase == .rest { startDictation() }
        }
        .onChange(
            of: Composer.isComposing(isDictating: dictation.phase != .rest, isFocused: focused.wrappedValue, text: text)
        ) { _, active in
            if active { beganComposing?() }
        }
        .onChange(of: dictation.phase != .rest, initial: true) { _, isActive in
            onDictating?(isActive)
            if isActive {
                isDictationShown = true
            } else if isDictationShown {
                hideDictationAfterFinalWords()
            }
        }
        .onChange(of: dictation.problem) { _, problem in
            if problem != nil, dictation.phase == .rest { hideDictationAfterFinalWords() }
        }
        .onChange(of: focused.wrappedValue) { _, isFocused in
            if isFocused, !text.isEmpty {
                run.setSelection(TextSelection(insertionPoint: text.endIndex))
            }
        }
        // Another message of the draft he edits came into the field: he goes on at its end.
        .onChange(of: resetKey) {
            if focused.wrappedValue { run.setSelection(TextSelection(insertionPoint: text.endIndex)) }
        }
        .onChange(of: text) { old, new in
            if let accepted = Composer.acceptingPromptSuggestion(
                old: old, new: new, suggestion: promptSuggestion, isDictating: isDictationShown
            ) {
                text = accepted
                run.setSelection(TextSelection(insertionPoint: accepted.endIndex))
                return
            }
            if old.isEmpty, new.count > 1, focused.wrappedValue {
                run.setSelection(TextSelection(insertionPoint: new.endIndex))
            }
        }
    }

    @ViewBuilder
    private func liveVoiceProblemCard(_ problem: LiveVoiceSession.Problem) -> some View {
        ComposerErrorCard {
            switch problem {
            case .micDenied:
                ProblemLine(
                    problem: .refused, fix: { openAppSettings(at: .microphone) }, discard: dismissLiveVoiceProblem)
            case .ended(let message):
                LiveVoiceEndedLine(message: message, dismiss: dismissLiveVoiceProblem)
            case .needs(let step, let message):
                LiveVoiceEndedLine(message: message, step: step, dismiss: dismissLiveVoiceProblem)
            }
        }
        .transition(.opacity.combined(with: .scale(scale: 0.96, anchor: .bottom)))
    }

    private func submit(_ words: String) {
        let input: MainSessionRequest.Input = run.hasDictatedText ? .dictated : .typed
        run.clearDictated()
        send(words, input)
    }

    private func startDictation() {
        isDictationShown = true
        run.start(text: text, isFocused: focused.wrappedValue)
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
                Glyph(.close, size: 16).foregroundStyle(Palette.fg)
                    .frame(width: Metrics.ratingMark, height: Metrics.ratingMark)
                    .glassEffect(Glass.bar.interactive(), in: .circle)
                    .frame(width: Metrics.tapTarget, height: Metrics.tapTarget)
                    .contentShape(.rect)
            }
            .buttonStyle(.plain)
            .accessibilityLabel(GlanceCopy.cancelDictation)
            .opacity(isActive ? 1 : 0)
            .allowsHitTesting(isActive)
            .accessibilityHidden(!isActive)
        }
        .frame(width: hasLeadingKey ? Metrics.tapTarget : 0)
        // As close to the field's side as to its top and bottom (the owner, 23 Dec 2026).
        .padding(.leading, hasLeadingKey ? -Metrics.Spacing.tight : Metrics.Spacing.zero)
    }

    private var hasLeadingKey: Bool { (plus != nil || isDictationShown) && !isPendantActive }

    private func pendantKeys(_ pendant: PendantComposer, dictation: Dictation) -> some View {
        HStack(spacing: Metrics.Spacing.xs) {
            Button(action: pendant.cancel) {
                Glyph(.close, size: 16)
                    .foregroundStyle(Palette.fg)
                    .frame(width: Metrics.ratingMark, height: Metrics.ratingMark)
                    .background(Circle().fill(Palette.fg.opacity(Metrics.Opacity.well)))
                    .frame(width: Metrics.Dictation.cardDiscMin, height: Metrics.tapTarget)
                    .contentShape(.rect)
            }
            .buttonStyle(.plain)
            .accessibilityLabel("Cancel Hey Life")
            SendKey(dictation: dictation, isLit: pendant.ask.canSend, send: pendant.send, isCard: true)
        }
    }

    private func pendantStatusText(_ shown: HeyLifePresentation) -> String {
        switch shown.glyph {
        case .listening: "Listening to your pendant…"
        default: shown.title
        }
    }

    /// Words on their own row line up with the + below and the bar's words above; with neither, the field's own leading
    /// inset holds them.
    private var wordsLeadingInset: CGFloat {
        plus != nil ? Metrics.Spacing.m : isUnderBar ? Metrics.Spacing.xs : Metrics.Spacing.zero
    }

    private var isPendantActive: Bool {
        pendant != nil && !isDictationShown && text.isEmpty
    }

    /// His words as his computer hears them; the phone's own hearing shows none, and the field keeps one row.
    private var showsPreview: Bool { isDictationShown && !run.dictation.preview.isEmpty }

    private var hidesTextField: Bool {
        isPendantActive || showsPreview || (isDictationShown && text.isEmpty)
    }

    private var isStacked: Bool {
        if isPendantActive { return true }
        if isSearch { return false }
        if showsPreview { return true }
        // While dictating with an empty draft, collapse to the sleek 1-row pill (waveform between × and keys)
        // even if the keyboard is open, matching ChatGPT's composer. With existing text, keep the text visible above.
        if isDictationShown && text.isEmpty { return false }
        return Composer.isStacked(isFocused: focused.wrappedValue, text: text)
    }

    /// Lets Dictating insert the final words before exposing the editor, then smoothly exits dictation via
    /// `motionState` so buttons and any error card transition cleanly instead of blinking.
    private func hideDictationAfterFinalWords() {
        Task { @MainActor in
            guard run.dictation.phase == .rest else { return }
            isDictationShown = false
        }
    }
}

/// The composer's row, four pieces: before the words (the + or the cross), the words, the keys, and the sound meter
/// between the first and the keys. `Animatable` on `stackProgress` (`0` = inline, `1` = stacked) so the container
/// height grows frame-by-frame while the foot row stays pinned to the bottom edge with zero vertical drop.
private struct ComposerLayout: Layout, Animatable {
    var stackProgress: CGFloat
    /// What the words' own symmetric padding moves over them once stacked: none under a bar.
    var topRoom: CGFloat

    var animatableData: AnimatablePair<CGFloat, CGFloat> {
        get { AnimatablePair(stackProgress, topRoom) }
        set { (stackProgress, topRoom) = (newValue.first, newValue.second) }
    }

    func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
        let width = proposal.width ?? 320
        let t = min(max(stackProgress, 0), 1)
        let (lead, keys) = (subviews[0].sizeThatFits(.unspecified), subviews[2].sizeThatFits(.unspecified))
        let foot = max(lead.height, keys.height, subviews[3].sizeThatFits(.unspecified).height)
        let words = words(
            subviews[1], width: wordsWidth(width, lead: lead, keys: keys, t: t), within: proposal.height, foot: foot * t
        ).size
        let inlineHeight = max(words.height, foot)
        let stackedHeight = words.height + foot
        return CGSize(width: width, height: inlineHeight + (stackedHeight - inlineHeight) * t)
    }

    func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) {
        let t = min(max(stackProgress, 0), 1)
        let (lead, keys) = (subviews[0].sizeThatFits(.unspecified), subviews[2].sizeThatFits(.unspecified))
        let foot = max(lead.height, keys.height)
        let (wordsProposal, wordsSize) = words(
            subviews[1], width: wordsWidth(bounds.width, lead: lead, keys: keys, t: t), within: proposal.height,
            foot: foot * t)
        let middle = bounds.maxY - foot / 2
        subviews[0].place(at: CGPoint(x: bounds.minX, y: middle), anchor: .leading, proposal: .unspecified)
        subviews[3].place(
            at: CGPoint(x: bounds.minX + lead.width, y: middle), anchor: .leading,
            proposal: .init(width: max(0, bounds.width - lead.width - keys.width), height: nil))
        // Lift words above `+` before sliding left over it so placeholder text never crosses through the `+` disc.
        let liftT = 1 - (1 - t) * (1 - t)
        let slideT = t * t
        let wordsX = bounds.minX + lead.width * (1 - slideT)
        // Shift the symmetric padding to the top on the same curve as the lift.
        let stackedY = bounds.minY + (wordsSize.height + topRoom) / 2
        let wordsY = bounds.midY * (1 - liftT) + stackedY * liftT
        subviews[1].place(at: CGPoint(x: wordsX, y: wordsY), anchor: .leading, proposal: wordsProposal)
        subviews[2].place(at: CGPoint(x: bounds.maxX, y: middle), anchor: .trailing, proposal: .unspecified)
    }

    /// The words at their whole height, or in the room left over the keys when the bar is offered less: there they
    /// scroll, never over what stands above them.
    private func words(
        _ words: LayoutSubview, width: CGFloat, within height: CGFloat?, foot: CGFloat
    ) -> (proposal: ProposedViewSize, size: CGSize) {
        let whole = ProposedViewSize(width: width, height: nil)
        let size = words.sizeThatFits(whole)
        guard let height, height.isFinite, size.height > height - foot else { return (whole, size) }
        let less = ProposedViewSize(width: width, height: max(0, height - foot))
        return (less, words.sizeThatFits(less))
    }

    private func wordsWidth(_ width: CGFloat, lead: CGSize, keys: CGSize, t: CGFloat) -> CGFloat {
        max(0, width - (lead.width + keys.width) * (1 - t))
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
        // Unfocused, show plain text without the inline pill so line metrics stay pixel-centered with + and mic
        // (Space can't be pressed until focused anyway).
        let label: Text = {
            guard isStacked else { return Text(suggestion).foregroundStyle(ink) }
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
                        .baselineOffset(
                            -((pill.size.height - UIFont.preferredFont(forTextStyle: .body).capHeight) / 2))
                } ?? Text("")
            return Text("\(Text(suggestion).foregroundStyle(ink))\u{2002}\(pillText)")
        }()
        label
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

extension Composer {
    internal static let stackedLineRange: ClosedRange<Int> = 1...8
    /// `TextField`'s `1...8` max height holds 6 lines once `.ownerMessage` line spacing is applied.
    internal static let stackedPreviewLines: Int = 6
    internal static let accessibilityLineRange: ClosedRange<Int> = 1...2
    internal static let inlineLineRange: ClosedRange<Int> = 1...1
}
