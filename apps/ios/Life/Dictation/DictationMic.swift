import AVFAudio
import Accessibility
import FieldDictation
import LifeUI
import SwiftUI
import UIKit

struct DictationMic: View {
    let dictation: Dictation
    var canSend = false
    /// Starts a run from rest (the field keeps its caret first).
    let start: () -> Void
    /// Ask Life's card: icon-only at rest, stop square while listening.
    var isCard = false
    /// Extra touch buffer extending left over the text side without moving or resizing the drawn disc.
    /// Zero whenever another button (Trash, Translate) sits to the left.
    var leadingHitInset: CGFloat = 0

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
            // Extend only the hit area left over the text side (net 0 layout delta) so a thumb near the left edge
            // reaches at least 44x44 pt + buffer without shifting any drawn pixel or shrinking neighbour buttons.
            // A real UIKit overlay view intercepts UIKit hit-testing ahead of the adjacent UITextView's touch slop.
            .padding(.leading, leadingHitInset)
            .overlay {
                MicPressView(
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
            }
            .padding(.leading, -leadingHitInset)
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
        case .cancel: dictation.abortInterruptedStart()
        case nil: break
        }
    }
}

/// One touch on the microphone: down, up, or taken away by the system (a scroll, an alert).
/// Backed by a real `UIView` so UIKit's `hitTest` delivers touches anywhere in the mic's hit rect (including the
/// left text-side buffer) directly to the recognizer before the adjacent `UITextView` can claim them.
private struct MicPressView: UIViewRepresentable {
    let down: () -> Void
    let up: () -> Void
    let takenAway: () -> Void

    final class Coordinator: NSObject {
        var down: () -> Void = {}
        var up: () -> Void = {}
        var takenAway: () -> Void = {}

        @objc func handle(_ recognizer: UILongPressGestureRecognizer) {
            switch recognizer.state {
            case .began: down()
            case .ended: up()
            case .cancelled, .failed: takenAway()
            default: break
            }
        }
    }

    func makeCoordinator() -> Coordinator { Coordinator() }

    func makeUIView(context: Context) -> UIView {
        let view = UIView()
        view.backgroundColor = .clear
        view.isAccessibilityElement = false
        let press = UILongPressGestureRecognizer(
            target: context.coordinator, action: #selector(Coordinator.handle(_:)))
        (press.minimumPressDuration, press.allowableMovement) = (0, .greatestFiniteMagnitude)
        view.addGestureRecognizer(press)
        return view
    }

    func updateUIView(_ uiView: UIView, context: Context) {
        (context.coordinator.down, context.coordinator.up, context.coordinator.takenAway) = (down, up, takenAway)
    }
}
