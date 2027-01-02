import AVFAudio
import Accessibility
import FieldDictation
import LifeOnboarding
import LifeUI
import ServerAPI
import SwiftUI

/// Every free-text field of the app but Ask Life's (`AskComposer`): typing, and dictation as the spec of 22 Nov draws it
/// (`docs/product/app-design/dictation-2026-11-22.md` in his data repo): the field ends with its keys, the microphone and,
/// where the field has a single submit, Send (`DictationKeys`). A tap on the microphone starts a run and the next stops it;
/// a hold talks while held and stops on release (`DictationPress`). At each stop the run's words land where the caret
/// was. While listening, a one-line field's text line holds the cancel, the time and the stream; a tall field takes them
/// on a line under its text. The caller supplies the field's styling.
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
    /// A field with a Send: the solid disc after the microphone. Every field with a single
    /// submit passes one (a matter's goal or next step, the new agent's goal) in place of its own Save or Start button; a
    /// card's answers stay buttons.
    var send: (() -> Void)?
    /// The caller's own run, for one that also writes at the caret (`FieldDictationRun.insert`).
    var heldRun: FieldDictationRun?
    /// Stable recovery key so failed dictation audio restores only to this field.
    var recoveryTarget: String? = nil
    /// A private chat never enters dictation or its recovery store.
    var typingOnly = false

    @FocusState private var ownFocus: Bool
    private var focus: FocusState<Bool>.Binding { focused ?? $ownFocus }
    @State private var ownRun = FieldDictationRun()
    private var run: FieldDictationRun { heldRun ?? ownRun }

    var body: some View {
        if typingOnly {
            field.autocorrectionDisabled().textInputAutocapitalization(.never)
        } else {
            dictatingField
        }
    }

    @ViewBuilder private var dictatingField: some View {
        let dictation = run.dictation
        VStack(alignment: .leading, spacing: Metrics.Spacing.xs) {
            if let problem = dictation.problem {
                ProblemLine(
                    problem: problem,
                    fix: { run.fix(problem, text: text, isFocused: focus.wrappedValue) },
                    discard: { run.cancel() }
                ).appears()
            }
            HStack(alignment: axis == .vertical ? .bottom : .center, spacing: Metrics.Spacing.s) {
                VStack(alignment: .leading, spacing: Metrics.Spacing.xs) {
                    // An empty tall field dictates on its one line, as a one-line field does.
                    let isLineInPlace = dictation.phase != .rest && (axis == .horizontal || text.isEmpty)
                    field.opacity(isLineInPlace ? 0 : 1)
                        .overlay(alignment: .leading) {
                            if isLineInPlace {
                                ListeningLine(dictation: dictation).appears()
                            }
                        }
                    if !isLineInPlace, dictation.phase != .rest {
                        ListeningLine(dictation: dictation).appears()
                    }
                }
                // One line sits centred on the keys; more grow up from them.
                .frame(minHeight: Metrics.tapTarget)
                DictationKeys(
                    dictation: dictation, hasWords: !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty,
                    send: send
                ) { run.start(text: text, isFocused: focus.wrappedValue) }
                .zIndex(1)
            }
        }
        .modifier(
            Dictating(
                run: run, text: $text, listens: listens, focused: focused, resetKey: "",
                recoveryTarget: recoveryTarget ?? "field:\(label ?? prompt)", target: .field
            ) { _ in send?() })
    }

    private var field: some View {
        TextField(prompt, text: $text, selection: run.selectionBinding, axis: axis).tint(Palette.fg)
            .accessibilityLabel(label ?? prompt)
            // As tall as its words: the page it stands on scrolls.
            .shows(landed: run.landedWords, in: text, lines: .max)
            .focused(focus)
    }
}

/// One field's dictation, held by the field (`DictationField`, `AskComposer`) as its `@State`: the run, and the caret
/// its words land at.
@MainActor @Observable final class FieldDictationRun {
    let dictation = Dictation(
        begin: { _ in throw Dictation.StartFailure.notStarted },
        words: { _ in throw AppleDictationError.modelUnavailable },
        refused: {
            #if DEBUG && targetEnvironment(simulator)
                if E2EComposer.replay != nil { return false }  // it opens no microphone
            #endif
            return AVAudioApplication.shared.recordPermission == .denied
        })
    /// Kept non-observed so dragging selection handles or moving the caret never invalidates the composer's SwiftUI
    /// body on every frame; programmatic caret moves go through `setSelection(_:)` which bumps `selectionRevision`.
    @ObservationIgnored var selection: TextSelection?
    private(set) var selectionRevision = 0

    func setSelection(_ next: TextSelection?) {
        selection = next
        selectionRevision += 1
    }

    var selectionBinding: Binding<TextSelection?> {
        Binding(
            get: {
                _ = self.selectionRevision
                return self.selection
            },
            set: { self.selection = $0 }
        )
    }
    /// The last words put in the field, for the field to fade them in and scroll to their end.
    private(set) var landedWords: LandedWords?
    /// The field's text as unsure words left it.
    private var unsureText: String?
    /// The text and caret when the run started: the keyboard goes away while he speaks, and the words land there
    /// (at the end when the text changed since).
    private var caret: (text: String, selection: TextSelection?)?
    /// The text and caret when the run started, as `DictatedText` reads them.
    var keptCaret: (text: String, selection: Range<String.Index>?)? {
        var picked: Range<String.Index>?
        if case .selection(let range)? = caret?.selection?.indices { picked = range }
        return caret.map { (text: $0.text, selection: picked) }
    }

    /// A run from rest.
    func start(text: String, isFocused: Bool) {
        keepCaret(text: text, isFocused: isFocused)
        dictation.start()
    }

    /// Keeps the caret for the words without toggling the keyboard. A field he is not in has no caret of his: SwiftUI
    /// gives one after its first letter to a text he never touched, which cut that text in two. The words go at the end.
    private func keepCaret(text: String, isFocused: Bool) {
        caret = (text, isFocused ? selection : nil)
    }

    /// `words` at his caret, in place of what he selected; the caret goes after them.
    func insert(_ words: String, in text: Binding<String>) {
        var picked: Range<String.Index>?
        if case .selection(let range)? = selection?.indices { picked = range }
        let now = text.wrappedValue
        guard let landing = DictatedText.inserting(words, into: now, at: (text: now, selection: picked)) else { return }
        text.wrappedValue = landing.text
        setSelection(TextSelection(insertionPoint: landing.caret))
    }

    /// The words at the caret he left, then, for a run stopped by Send, the Send, which reads the text with them.
    /// Never drops landed words when `keptCaret` is nil (e.g. after recovery retry or view reload): appends to the
    /// draft instead, and deletes the on-disk recovery file ONLY after insertion succeeds.
    /// Returns `false` if this field cannot claim the result.
    @discardableResult
    func land(
        _ landed: Dictation.Landed, in text: Binding<String>, target: Dictation.Target, destination: String?,
        send: ((String) -> Void)?
    ) -> Bool {
        guard dictation.claimLanded(landed, in: destination) else { return false }
        let kept = keptCaret ?? (text: text.wrappedValue, selection: nil)
        caret = nil
        let willSend = dictation.shouldSend(landed, to: target)
        // Pass the exact completed text through. A same-turn SwiftUI binding read can still show the old draft.
        var completed = text.wrappedValue
        if let landing = DictatedText.inserting(landed.words, into: text.wrappedValue, at: kept) {
            completed = landing.text
            if !willSend {
                text.wrappedValue = completed
                setSelection(TextSelection(insertionPoint: landing.caret))
                landedWords = LandedWords(
                    landed.words.trimmingCharacters(in: .whitespacesAndNewlines), endingAt: landing.caret,
                    in: completed,
                    isFading: dictation.preview.isEmpty)
            }
            hasDictatedText = true
            dictation.confirmLanded(landed.recoveryID)
            AccessibilityNotification.Announcement(landed.words).post()
        } else if !landed.words.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
            let trimmed = landed.words.trimmingCharacters(in: .whitespacesAndNewlines)
            completed = text.wrappedValue.isEmpty ? trimmed : text.wrappedValue + " " + trimmed
            if !willSend {
                text.wrappedValue = completed
                setSelection(TextSelection(insertionPoint: completed.endIndex))
                landedWords = LandedWords(
                    trimmed, endingAt: completed.endIndex, in: completed, isFading: dictation.preview.isEmpty)
            }
            hasDictatedText = true
            dictation.confirmLanded(landed.recoveryID)
            AccessibilityNotification.Announcement(trimmed).post()
        } else {
            // Empty land (allowed for ordinary `.field`): clean up any recovery file so nothing orphans on disk.
            dictation.confirmLanded(landed.recoveryID)
        }
        if landed.isUnsure, !willSend {
            unsureText = completed
            dictation.markUnsure()
        }
        if willSend { send?(completed) }
        return true
    }

    /// Whether dictation contributed words to the current draft text.
    private(set) var hasDictatedText = false

    func clearDictated() { hasDictatedText = false }

    /// He changed or sent words marked unsure: the mark goes.
    func textChanged(to now: String) {
        if now.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty { hasDictatedText = false }
        guard now != unsureText else { return }
        unsureText = nil
        dictation.clearUnsure()
    }

    /// The unsure words are still there as they landed, after a run he cancelled or a page he left: so is the mark.
    func keepUnsure(_ text: String) {
        if text == unsureText, dictation.problem == nil { dictation.markUnsure() }
    }

    /// Stops the run and explicitly discards any saved recovery audio.
    func cancel() {
        dictation.cancel()
        caret = nil
    }

    /// Suspends active capture on navigation/routing changes without deleting unlanded recovery audio on disk.
    func suspend(clearProblem: Bool) {
        dictation.suspend(clearProblem: clearProblem)
    }

    func fix(_ problem: Dictation.Problem, text: String, isFocused: Bool) {
        if problem == .notWritten { keepCaret(text: text, isFocused: isFocused) }  // Speak again starts a run
        dictation.fix(openSettings: { openAppSettings(at: .microphone) })
    }
}

extension DictationField {
    @ViewBuilder static var catalogStates: some View {
        ForEach(Array([Dictation.Phase.starting, .listening, .writing].enumerated()), id: \.offset) { _, phase in
            let sample = Dictation.catalogSample(phase)
            ListeningLine(dictation: sample)
            DictationKeys(dictation: sample, hasWords: false, send: {}, start: {}).disabled(true)
        }
        ListeningLine(dictation: .catalogSample(.writing, sends: true))
        ForEach(
            Array(
                [
                    Dictation.Problem.refused, .busy, .notStarted, .unsupportedDevice, .unsupportedLanguage, .unsure,
                    .notWritten, .notWrittenRetry(Data()), .localUnavailable(Data()), .notReached(Data()),
                    .hostNotReady(Data()), .hostOff(Data()), .nothingHeard(Data()),
                    .hostFailed(reason: "the speech service is busy or off", audio: Data()),
                ].enumerated()),
            id: \.offset
        ) { _, problem in
            ProblemLine(problem: problem) {}
        }
    }
}

extension FieldDictationRun {
    /// Ask Life's composer (`AskComposer`) draws the same pieces as the plain field, in its own layout.
    func problemLine(_ problem: Dictation.Problem, fix: @escaping () -> Void) -> some View {
        ProblemLine(problem: problem, fix: fix) {
            Motion.animate(Motion.standard) { self.cancel() }
        }
    }

    var stream: some View { DictationStream(dictation: dictation) }
}
