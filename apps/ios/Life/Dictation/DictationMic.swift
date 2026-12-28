import AVFAudio
import Accessibility
import FieldDictation
import LifeUI
import SwiftUI

struct DictationMic: View {
    let dictation: Dictation
    var canSend = false
    /// Starts a run from rest (the field keeps its caret first).
    let start: () -> Void
    /// Ask Life's card: icon-only at rest, stop square while listening.
    var isCard = false

    @State private var press = DictationPress()

    private var isRunning: Bool { dictation.phase == .starting || dictation.phase == .listening }
    private var isWritingStop: Bool { dictation.phase == .writing && !dictation.isSending }
    private var showsCardDisc: Bool { isRunning || isWritingStop || press.isHolding }

    var body: some View {
        // The recognizer needs one view for the whole press, even as the mic
        // changes to the meter and SwiftUI removes the outgoing glyph.
        ZStack { glyph }
            .frame(width: Metrics.ratingMark, height: Metrics.ratingMark)
            .glassEffect(glass, in: .circle)
            .scaleEffect(press.isHolding ? Metrics.Dictation.holdScale : 1)
            .motion(Motion.thumbGrows, value: press.isHolding)
            .motion(Motion.standard, value: dictation.phase)
            .motion(Motion.standard, value: dictation.isSending)
            .frame(
                minWidth: isCard ? Metrics.Dictation.cardDiscMin : Metrics.tapTarget,
                maxWidth: isCard ? .infinity : nil,
                minHeight: Metrics.tapTarget
            )
            .contentShape(.rect)
            // UIKit's press, not a SwiftUI drag: on iOS 26 the run starting under the finger cancels a drag without
            // ending it, which read as taken away and dropped the run a tap had just started.
            .gesture(
                MicPress(
                    down: pressed,
                    up: { act(press.release(at: Self.now)) },
                    takenAway: {
                        let phaseBefore = dictation.phase
                        let a = press.takenAway()
                        appEvent(
                            "dictation.press_cancelled",
                            ["phase": "\(phaseBefore)", "act": a.map { "\($0)" } ?? "nil"]
                        )
                        act(a)
                    })
            )
            .accessibilityElement()
            .accessibilityLabel(isRunning ? "Stop dictating" : dictation.phase == .writing ? "Transcribing" : "Dictate")
            .accessibilityAddTraits(.isButton)
            .accessibilityAction { dictation.phase == .rest ? begin() : dictation.tap() }
            .accessibilityAction(named: GlanceCopy.send) { if canSend, isRunning { dictation.send() } }
    }

    private var glass: Glass {
        if isCard {
            return (isRunning || isWritingStop) ? .regular.tint(Palette.tint).interactive() : Glass.bar.interactive()
        }
        return isRunning ? .regular.tint(Palette.fg).interactive() : Glass.bar.interactive()
    }

    @ViewBuilder private var glyph: some View {
        switch dictation.phase {
        case .writing where !dictation.isSending: Spinner(size: .regular).foregroundStyle(Palette.fg)
        case .starting, .listening:
            if isCard {
                Glyph(.stop, size: Metrics.Dictation.cardStopGlyph).foregroundStyle(Palette.fg)
            } else {
                VoiceMark(level: dictation.levels.last ?? 0)
            }
        case .rest, .writing:
            Glyph(.mic, size: isCard ? Metrics.Dictation.cardMicGlyph : Metrics.Dictation.fieldMicGlyph)
                .foregroundStyle(dictation.isRefused || dictation.isSending ? Palette.muted : Palette.fg)
        }
    }

    private static var now: Double { ProcessInfo.processInfo.systemUptime }

    private func pressed() {
        let at = Self.now
        act(press.press(at: at, isRunning: dictation.phase != .rest))
        Task {
            do { try await Task.sleep(for: .seconds(DictationPress.holdAfter)) } catch { return }
            if isRunning { press.held(since: at) }
        }
    }

    /// Felt at once: the run is starting and opens the microphone after this. A refused one stays at rest.
    private func begin() {
        start()
        if dictation.phase != .rest { Haptics.play(.medium) }
    }

    private func act(_ act: DictationPress.Act?) {
        switch act {
        case .start: begin()
        case .stop: dictation.stop()
        case .cancel: dictation.cancel()
        case nil: break
        }
    }
}

/// One touch on the microphone: down, up, or taken away by the system (a scroll, an alert).
private struct MicPress: UIGestureRecognizerRepresentable {
    let down: () -> Void
    let up: () -> Void
    let takenAway: () -> Void

    func makeUIGestureRecognizer(context: Context) -> UILongPressGestureRecognizer {
        let press = UILongPressGestureRecognizer()
        (press.minimumPressDuration, press.allowableMovement) = (0, .greatestFiniteMagnitude)
        return press
    }

    func handleUIGestureRecognizerAction(_ recognizer: UILongPressGestureRecognizer, context: Context) {
        switch recognizer.state {
        case .began: down()
        case .ended: up()
        case .cancelled, .failed: takenAway()
        default: break
        }
    }
}
