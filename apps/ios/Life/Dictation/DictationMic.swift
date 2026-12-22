import AVFAudio
import Accessibility
import FieldDictation
import LifeUI
import SwiftUI

struct DictationMic: View {
    let dictation: Dictation
    @Binding var press: DictationPress
    /// Starts a run from rest (the field keeps its caret first).
    let start: () -> Void
    /// Ask Life's card: icon-only at rest, stop square while listening.
    var isCard = false

    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    /// How high a slide that sent was let go, while the microphone flies on from there; nil once it is home.
    @State private var flight: Double?
    @State private var isGone = false

    private var isRunning: Bool { dictation.phase == .starting || dictation.phase == .listening }
    private var isWritingStop: Bool { dictation.phase == .writing && !dictation.isSending }
    private var showsCardDisc: Bool { isRunning || isWritingStop || press.isArmed || flight != nil || press.isHolding }

    var body: some View {
        glyph
            .frame(width: Metrics.ratingMark, height: Metrics.ratingMark)
            .background {
                if isCard {
                    // At rest, the composer's round well; held, running, or waiting for Stop transcript, its disc.
                    Circle().fill(
                        press.isArmed || flight != nil
                            ? Palette.fg
                            : isRunning || isWritingStop
                                ? Palette.tint
                                : showsCardDisc
                                    ? Palette.fg.opacity(Metrics.Opacity.dim - Metrics.Opacity.faded)
                                    : Palette.fg.opacity(Metrics.Opacity.well)
                    )
                }
            }
            .modifier(CardOrGlass(isCard: isCard, glass: glass))
            .overlay(alignment: .top) {
                if press.isHolding, press.canSend, !press.isArmed {
                    Image(systemName: "chevron.up").font(.metaStrong)
                        .foregroundStyle(Palette.muted).offset(y: -Metrics.Dictation.holdHintLift).transition(.opacity)
                }
            }
            .scaleEffect(
                isGone ? Metrics.Dictation.goneScale : press.isHolding ? Metrics.Dictation.holdScale : 1
            )
            .offset(
                y: reduceMotion
                    ? 0
                    : -(flight.map { $0 + (isGone ? Metrics.Dictation.sendFlightExtra : 0) } ?? press.lift)
            )
            .opacity(isGone ? 0 : 1)
            // With the thumb while it is down, home with a little spring once it lets go.
            .animation(
                press.isDown ? Motion.thumbFollows : Motion.thumbHome,
                value: press.lift
            )
            .animation(Motion.thumbGrows, value: press.isHolding)
            .motion(Motion.armed, value: press.isArmed)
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
                    down: pressed, moved: { press.move(up: $0) }, up: { act(press.release(at: Self.now)) },
                    takenAway: { act(press.takenAway()) })
            )
            // Letting go disarms too, and is the send's own tap: only a slide back down is felt here.
            .haptic(trigger: press.isArmed) { _, armed in
                armed ? .impact(flexibility: .rigid) : press.isDown ? .impact(flexibility: .soft, intensity: 0.5) : nil
            }
            .accessibilityElement()
            .accessibilityLabel(isRunning ? "Stop dictating" : dictation.phase == .writing ? "Transcribing" : "Dictate")
            .accessibilityAddTraits(.isButton)
            .accessibilityAction { dictation.phase == .rest ? begin() : dictation.tap() }
            .accessibilityAction(named: GlanceCopy.send) { if press.canSend, isRunning { dictation.send() } }
    }

    private var glass: Glass {
        if press.isArmed || flight != nil { return .regular.tint(Palette.fg).interactive() }
        return isRunning ? .regular.tint(Palette.fg).interactive() : Glass.bar.interactive()
    }

    @ViewBuilder private var glyph: some View {
        if press.isArmed || flight != nil {
            Glyph(.send).foregroundStyle(Palette.on)
        } else {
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
    }

    private static var now: Double { ProcessInfo.processInfo.systemUptime }

    private func pressed() {
        let at = Self.now
        act(press.press(at: at, isRunning: dictation.phase != .rest))
        Task {
            try? await Task.sleep(for: .seconds(DictationPress.holdAfter))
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
        case .send: fly()
        case nil: break
        }
    }

    /// The slide that sends: the run stops with `sends`, and the microphone flies on from where it was let go, then is
    /// home again, still.
    private func fly() {
        let from = press.lift
        dictation.send()
        guard !reduceMotion else { return }
        flight = from
        Motion.animate(Motion.flightOff) {
            isGone = true
        } completion: {
            var still = Transaction()
            still.disablesAnimations = true
            withTransaction(still) { (flight, isGone) = (nil, false) }
        }
    }
}

/// One touch on the microphone: down, how far up it moved, and up, or taken away by the system (a scroll, an alert).
private struct MicPress: UIGestureRecognizerRepresentable {
    let down: () -> Void
    let moved: (Double) -> Void
    let up: () -> Void
    let takenAway: () -> Void

    func makeUIGestureRecognizer(context: Context) -> UILongPressGestureRecognizer {
        let press = UILongPressGestureRecognizer()
        (press.minimumPressDuration, press.allowableMovement) = (0, .greatestFiniteMagnitude)
        return press
    }

    func makeCoordinator(converter: CoordinateSpaceConverter) -> Coordinator { Coordinator() }

    func handleUIGestureRecognizerAction(_ recognizer: UILongPressGestureRecognizer, context: Context) {
        let y = context.converter.localLocation.y
        switch recognizer.state {
        case .began:
            context.coordinator.startY = y
            down()
        case .changed: moved(context.coordinator.startY - y)
        case .ended: up()
        case .cancelled, .failed: takenAway()
        default: break
        }
    }

    final class Coordinator { var startY = 0.0 }
}
