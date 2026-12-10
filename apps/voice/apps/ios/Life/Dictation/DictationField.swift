import AVFAudio
import Accessibility
import FieldDictation
import Library
import LifeUI
import ServerAPI
import SwiftUI

/// Every free-text field of the app but Ask Life's (`AskComposer`): typing, and dictation as the spec of 22 Nov draws it
/// (`docs/product/app-design/dictation-2026-11-22.md` in his data repo): the field ends with its keys, the microphone and,
/// where the field has a single submit, Send (`DictationKeys`). A tap on the microphone starts a run and the next stops it;
/// a hold talks while held; a hold slid up sends (`DictationPress`). At each stop the run's words land where the caret
/// was. While listening, a one-line field's text line holds the cancel, the time and the stream; a tall field takes them
/// on a line under its text. Heard instantly (his `dictationHeard` switch), the words show as they come, fading in
/// (`LiveWordsText`). A field's font, colour, line limit, padding and box stay its caller's.
struct DictationField: View {
    let prompt: String
    /// What VoiceOver calls the field, when its prompt doesn't say it (a row's label).
    var label: String?
    @Binding var text: String
    var axis = Axis.horizontal
    var focused: FocusState<Bool>.Binding?
    /// Whether the field listens as it appears (Ask Life opened by its button: the press that opened it was the
    /// microphone's).
    var listens = false
    /// A field with a Send: the solid disc after the microphone, and a hold slid up from it. Every field with a single
    /// submit passes one (a matter's goal or next step, the new agent's goal) in place of its own Save or Start button; a
    /// card's answers stay buttons.
    var send: (() -> Void)?

    @State private var run = FieldDictationRun()

    var body: some View {
        let dictation = run.dictation
        VStack(alignment: .leading, spacing: Metrics.Spacing.xs) {
            if let problem = dictation.problem {
                ProblemLine(problem: problem) { run.fix(problem, text: text, focused: focused) }.appears()
            }
            HStack(alignment: axis == .vertical ? .bottom : .center, spacing: Metrics.Spacing.s) {
                VStack(alignment: .leading, spacing: Metrics.Spacing.xs) {
                    // An empty tall field dictates on its one line, as a one-line field does.
                    let isLineInPlace = dictation.phase != .rest && (axis == .horizontal || text.isEmpty)
                    let isTallLive = !isLineInPlace && run.isLive
                    // Both stay in the stack: the field keeps its height, the live text grows it as words come.
                    ZStack(alignment: .topLeading) {
                        field.opacity(isLineInPlace || isTallLive ? 0 : 1)
                        if isTallLive {
                            let (head, tail) = DictatedText.parts(in: text, at: run.keptCaret)
                            // The caller's line limit holds; past it, the newest words stay in sight.
                            LiveWordsText(head: head, words: run.live?.words ?? [], tail: tail).truncationMode(.head)
                        }
                    }
                    .overlay(alignment: .leading) {
                        if isLineInPlace {
                            ListeningLine(
                                dictation: dictation, live: run.isLive ? run.live : nil, isOnTheMac: run.isOnTheMac
                            ).appears()
                        }
                    }
                    if !isLineInPlace, dictation.phase != .rest {
                        ListeningLine(dictation: dictation, live: nil, isOnTheMac: run.isOnTheMac).appears()
                    }
                }
                // One line sits centred on the keys; more grow up from them.
                .frame(minHeight: Metrics.tapTarget)
                DictationKeys(
                    dictation: dictation, hasWords: !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty,
                    send: send, start: { run.start(text: text, focused: focused) })
            }
        }
        .dictating(run, text: $text, listens: listens, focused: focused, send: send)
    }

    @ViewBuilder private var field: some View {
        let field = TextField(prompt, text: $text, selection: $run.selection, axis: axis).tint(Palette.fg)
            .accessibilityLabel(label ?? prompt)
        if let focused { field.focused(focused) } else { field }
    }
}

/// One field's dictation, held by the field (`DictationField`, `AskComposer`) as its `@State`: the run, and the caret
/// its words land at.
@MainActor @Observable final class FieldDictationRun {
    let dictation = Dictation(
        begin: { _ in throw Dictation.StartFailure.notStarted },
        words: { _ in throw ServerClient.ClientError.notPaired },
        refused: { AVAudioApplication.shared.recordPermission == .denied })
    var selection: TextSelection?
    /// The text and caret when the run started: the keyboard goes away while he speaks, and the words land there
    /// (at the end when the text changed since).
    private var caret: (text: String, selection: TextSelection?)?
    /// Instant dictation's stream, the app's one (`SyncStore.liveWords`): set with the run's `begin` and `words` as the
    /// field appears.
    var live: LiveWords?

    /// This field's run is heard instantly and has words (a stream that failed keeps them until the Mac's land): only
    /// one microphone runs at a time.
    var isLive: Bool { dictation.phase != .rest && live?.words.isEmpty == false }

    /// The stream failed: the Mac writes this run.
    var isOnTheMac: Bool { live?.hasFailed == true }

    /// The text and caret when the run started, as `DictatedText` reads them.
    var keptCaret: (text: String, selection: Range<String.Index>?)? {
        var picked: Range<String.Index>?
        if case .selection(let range)? = caret?.selection?.indices { picked = range }
        return caret.map { (text: $0.text, selection: picked) }
    }

    /// A run from rest.
    func start(text: String, focused: FocusState<Bool>.Binding?) {
        keepCaret(text: text, focused: focused)
        dictation.start()
    }

    /// Keeps the caret for the words, and puts the keyboard away while he speaks: the words don't bring it back.
    private func keepCaret(text: String, focused: FocusState<Bool>.Binding?) {
        caret = (text, selection)
        focused?.wrappedValue = false
        UIApplication.shared.sendAction(#selector(UIResponder.resignFirstResponder), to: nil, from: nil, for: nil)
    }

    /// The words at the caret he left, then, for a run stopped by Send, the Send, which reads the text with them.
    /// Dropped if `cancel()` already cleared `caret` (e.g. re-pair or draft closure mid-transcription).
    func land(_ landed: Dictation.Landed, in text: Binding<String>, send: (() -> Void)?) {
        live?.clear()
        guard let kept = keptCaret else { return }
        caret = nil
        // A run that heard nothing still sends what the field holds, when it was stopped by Send.
        if let landing = DictatedText.inserting(landed.words, into: text.wrappedValue, at: kept) {
            text.wrappedValue = landing.text
            selection = TextSelection(insertionPoint: landing.caret)
            AccessibilityNotification.Announcement(landed.words).post()
        }
        if landed.sends { send?() }
    }

    /// Stops the run and drops its words and captured caret.
    func cancel() {
        dictation.cancel()
        live?.clear()
        caret = nil
    }

    func fix(_ problem: Dictation.Problem, text: String, focused: FocusState<Bool>.Binding?) {
        if problem == .notWritten { keepCaret(text: text, focused: focused) }  // Speak again starts a run
        dictation.fix {
            if let url = URL(string: UIApplication.openSettingsURLString) { UIApplication.shared.open(url) }
        }
    }
}

extension View {
    /// What every dictating field does around its run: the motion and haptics of its phases, the run begun as it appears
    /// (and started at once when it `listens`), ended as it goes, and its words landed.
    func dictating(
        _ run: FieldDictationRun, text: Binding<String>, listens: Bool, focused: FocusState<Bool>.Binding?,
        resetKey: String = "", send: (() -> Void)?
    ) -> some View {
        modifier(
            Dictating(
                run: run, text: text, listens: listens, focused: focused, resetKey: resetKey,
                send: send))
    }
}

/// Why the last press brought no words, on the field's top line in `flag`, and its quiet link when one fixes it.

/// The field's keys, two 36 discs (44 to hit) in one glass container, so they sample each other and melt as the
/// microphone leaves and comes home: the microphone, clear glass, and Send, a solid `fg` disc (the Claude app's Stop,
/// his reference of 22 Nov), only where the field has a Send. Send is lit with words or a run to send.

/// Send: a solid `fg` disc, the arrow in `on`; quiet translucent ring when empty inside the Liquid Glass pill,
/// the spinner while a run it stopped is written. Tapped while a run is under way, it stops the run and sends once the words land.

/// The microphone: icon-only inside the Liquid Glass input pill at rest, acquiring a solid `fg` disc while held,
/// recording, or sliding up to send; clear glass disc on inline fields. Held, 1.12 big with a chevron over it where
/// a slide sends; slid up, it follows the thumb (`DictationPress.lift`) and, armed, turns into Send; let go armed,
/// it flies on up and fades, decisive.

/// Life's voice mark while he speaks: five rounded bars, the middle tallest (the Ask Life button's mark), their height
/// following his level, in `on` on the `ai` glass.

/// While listening: cancel, the run's time and the stream; while writing: cancel, "Writing…" ("Sending…" for a run
/// that sends) and the stream, still and dim. An instant run's words (`live`, a one-line field's) take the stream's place; a stream that failed says the
/// Mac writes this run.

/// The run's sound: bars 2.5 wide and 2.5 apart, 3 high in silence (dots) to 22, born at the right and moving left one
/// bar per sample, continuously (a step per sample under Reduce Motion), faded over the last 48 points; flat dots at 35%
/// where nothing was heard yet.

/// Instant dictation's words between the field's own text (`head`, `tail`), each glyph fading in from the left as its
/// word lands (`LiveWords.opacity`); a word already shown never fades again, so a partial turning final doesn't flicker.
/// With Reduce Motion they appear at once.

/// A frame every 1/60 s from now until `end`, then one at it.
struct FramesUntil: TimelineSchedule {
    let end: Date

    func entries(from start: Date, mode: TimelineScheduleMode) -> AnyIterator<Date> {
        var next: Date? = min(start, end)
        return AnyIterator {
            guard let now = next else { return nil }
            next = now < end ? min(now.addingTimeInterval(1.0 / 60), end) : nil
            return now
        }
    }
}

/// Which live word a run of text is.
struct SpokenWord: TextAttribute {
    let index: Int
}

/// Draws a live word glyph by glyph at its opacity now; the field's own text as it is.
struct WordFade: TextRenderer {
    let words: [LiveWord]
    let now: Date

    func draw(layout: Text.Layout, in context: inout GraphicsContext) {
        for run in layout.flatMap({ $0 }) {
            guard let index = run[SpokenWord.self]?.index, words.indices.contains(index) else {
                context.draw(run)
                continue
            }
            for (glyph, slice) in run.enumerated() {
                var faded = context
                faded.opacity = LiveWords.opacity(of: words[index], glyph: glyph, at: now)
                faded.draw(slice)
            }
        }
    }
}

#if DEBUG
    extension DictationField {
        @ViewBuilder static var catalogStates: some View {
            ForEach(Array([Dictation.Phase.starting, .listening, .writing].enumerated()), id: \.offset) { _, phase in
                let sample = Dictation.catalogSample(phase)
                ListeningLine(dictation: sample, live: nil)
                DictationKeys(dictation: sample, hasWords: false, send: {}, start: {}).disabled(true)
            }
            ListeningLine(dictation: .catalogSample(.writing, sends: true), live: nil)
            ForEach(
                Array([Dictation.Problem.refused, .busy, .notStarted, .notWritten, .notReached(Data())].enumerated()),
                id: \.offset
            ) { _, problem in
                ProblemLine(problem: problem) {}
            }
        }
    }
#endif

extension FieldDictationRun {
    /// Ask Life's composer (`AskComposer`) draws the same pieces as the plain field, in its own layout.
    func problemLine(_ problem: Dictation.Problem, fix: @escaping () -> Void) -> some View {
        ProblemLine(problem: problem, fix: fix)
    }

    var stream: some View { DictationStream(dictation: dictation) }

    func keys(hasWords: Bool, send: @escaping () -> Void, start: @escaping () -> Void) -> some View {
        DictationKeys(dictation: dictation, hasWords: hasWords, send: send, start: start, isCard: true)
    }

    func liveWords(head: String, tail: String) -> some View {
        LiveWordsText(head: head, words: live?.words ?? [], tail: tail)
    }
}
