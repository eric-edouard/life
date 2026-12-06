import SwiftUI

/// Named motion. Under Reduce Motion, apply these through `motion(_:value:)` so changes land without movement.
enum Motion {
    /// State changes in place: selection, a badge changing, the summary expanding.
    static let standard = Animation.smooth(duration: 0.3)
    /// The keyboard's own curve (UIKit's keyboard spring): what moves with the keyboard (the composer taking its stacked
    /// shape, the thread keeping its bottom) moves as one with it, never on a curve of its own.
    static let keyboard = Animation.interpolatingSpring(mass: 3, stiffness: 1000, damping: 500)
    /// Something arriving: the selection bar, a card appearing.
    static let rise = Animation.spring(duration: 0.35, bounce: 0.12)
    /// A reaction landing on a bubble: a quick, springy pop, as a message reaction does.
    static let react = Animation.spring(duration: 0.4, bounce: 0.45)
    /// Turn by turn's spring (the prototype's `--spring`): his words rising, shrinking to a caption, an answer landing.
    static let turn = Animation.spring(duration: 0.62, bounce: 0.2)
    /// Something going: fades and moves 8 pt the way it came.
    static let leave = Animation.easeIn(duration: leaving)
    private static let leaving: TimeInterval = 0.2
    /// A row or group that comes or goes: enters with `rise`, leaves with `leave`; `.identity` under Reduce Motion.
    static let appears = AnyTransition.asymmetric(
        insertion: .opacity.combined(with: .offset(y: -8)).animation(rise),
        removal: .opacity.combined(with: .offset(y: -8)).animation(leave))
    /// An ask he answered: slides off to the leading edge as the next comes in from the trailing one, and back from the
    /// leading edge on Undo.
    static let passes = AnyTransition.move(edge: .leading)
    /// His tap's result taking the ask's place: it rises 12 pt once the ask has faded (`leave`), so the two never show
    /// over each other; it goes the way an answered ask goes (`passes`) as the next comes in.
    static let result = AnyTransition.asymmetric(insertion: resultRises, removal: passes)
    /// A new state of the result (sending, sent, not sent): the last one fades (`leave`), then the new one rises.
    static let resultFace = AnyTransition.asymmetric(insertion: resultRises, removal: .opacity.animation(leave))
    private static let resultRises = AnyTransition.opacity.combined(with: .offset(y: 12)).animation(
        rise.delay(leaving))
    /// The ask coming back after a result: in from the trailing edge, as the next ask does; it fades as the result rises.
    static let ask = AnyTransition.asymmetric(insertion: .move(edge: .trailing), removal: .opacity.animation(leave))
    /// A cross-fade (`standard`), carrying its own animation: what every transition becomes under Reduce Motion, where
    /// `motion(_:value:)` gives none, and the way a read's faces change.
    static let fade = AnyTransition.opacity.animation(standard)
    /// Something landing in the thread (a row, one of Life's blocks): rises 8 pt from blur, as the prototype's `rise`;
    /// leaves with `leave`. A cross-fade under Reduce Motion (`appears`).
    static let arrives = AnyTransition.modifier(
        active: Blurred(amount: 1), identity: Blurred(amount: 0)
    ).animation(rise)
    /// A row's wash on a change of state: it lights and fades, so the eye finds what changed.
    static let wash = Animation.easeOut(duration: 1.4)
    static let washLevel = 0.1
    /// One sweep of the thinking line's shimmer.
    static let shimmer: TimeInterval = 2
    /// A new line of the live log sliding in from the top.
    static let logLine = Animation.spring(duration: 0.25)
    /// The transcript scrolling to follow the spoken passage.
    static let follow = Animation.timingCurve(0.2, 0.7, 0.2, 1, duration: 0.7)
    /// One breath of the lit lens.
    static let pulse: TimeInterval = 2.4
    /// The lit lens breathing: half a pulse each way, forever.
    static let breath = Animation.easeInOut(duration: pulse / 2).repeatForever()
    /// The dictation thumb: following the finger while it is down, home with a little spring, growing when held, the
    /// armed state arriving, the mark flying off, and the level bars moving.
    static let thumbFollows = Animation.interactiveSpring(duration: 0.2)
    static let thumbHome = Animation.spring(duration: 0.4, bounce: 0.25)
    static let thumbGrows = Animation.spring(duration: 0.3, bounce: 0.2)
    static let armed = Animation.easeOut(duration: 0.15)
    static let flightOff = Animation.spring(duration: 0.22, bounce: 0)
    static let level = Animation.easeOut(duration: 0.12)
    /// Sent words lifting out of the input pill into their bubble in the thread.
    static let sendFlight = Animation.spring(duration: 0.44, bounce: 0.14)
    /// A drafted part's shadow going once it is sent.
    static let undrafted = Animation.easeOut(duration: 0.2)
    /// Brand L launch splash: smooth critical-damped scale-down + fade-out onto the canvas.
    static let splashDismiss = Animation.smooth(duration: 0.36)
    /// Full-screen onboarding cinematic stage choreography: critically damped, zero overshoot.
    static let onboardingStep = Animation.smooth(duration: 0.42)
    static let onboardingExit = Animation.easeIn(duration: 0.20)
    static let onboardingEnter = Animation.smooth(duration: 0.44)
    static let onboardingButton = Animation.smooth(duration: 0.30)
    static let onboardingApproved = Animation.smooth(duration: 0.38)
    static let allSetBloom = Animation.smooth(duration: 0.72)
    /// Tactile action pill & setup-row motion tokens.
    static let pillPress = Animation.spring(duration: 0.22, bounce: 0.2)
    static let pillLoading = Animation.spring(duration: 0.34, bounce: 0.14)
    static let pillApproved = Animation.spring(duration: 0.44, bounce: 0.28)
    static let pillIdle = Animation.spring(duration: 0.36, bounce: 0.12)
    static let setupList = Animation.spring(duration: 0.42, bounce: 0.08)
    static let setupAllSet = Animation.spring(duration: 0.46, bounce: 0.14)
    /// In-chat full-screen overlay zoom & progressive backdrop blur choreography.
    static let zoomOpen = Animation.spring(duration: 0.42, bounce: 0.06)
    static let zoomClose = Animation.smooth(duration: 0.26)
    static let zoomSnap = Animation.spring(duration: 0.34, bounce: 0.12)
    /// The overlay's backdrop blur: slower than the zoom and even from end to end, never bunched at one end.
    static let veilIn = Animation.easeInOut(duration: 0.55)
    static let veilOut = Animation.easeInOut(duration: 0.4)
}

extension Motion {
    /// `withAnimation` that changes at once under Reduce Motion: the one way to animate a state change from code.
    static func animate(_ animation: Animation = standard, _ change: () -> Void) {
        if UIAccessibility.isReduceMotionEnabled { change() } else { withAnimation(animation, change) }
    }
}

extension View {
    /// `animation(_:value:)` that becomes an instant change under Reduce Motion.
    func motion(_ animation: Animation?, value: some Equatable) -> some View {
        modifier(ReduceMotionAnimation(animation: animation, value: value))
    }
}

private struct ReduceMotionAnimation<Value: Equatable>: ViewModifier {
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    let animation: Animation?
    let value: Value

    func body(content: Content) -> some View {
        content.animation(reduceMotion ? nil : animation, value: value)
    }
}

private struct Appears: ViewModifier {
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    let transition: AnyTransition

    func body(content: Content) -> some View {
        content.transition(reduceMotion ? Motion.fade : transition)
    }
}

extension View {
    /// How a view comes and goes (`Motion.appears` for a row or group), a cross-fade under Reduce Motion: the one way to
    /// give a view a transition.
    func appears(_ transition: AnyTransition = Motion.appears) -> some View {
        modifier(Appears(transition: transition))
    }

    /// A view whose face changes with `face` (a sheet's phase, an action's state): the old face fades out as the new
    /// fades in, as a read's faces do; the same face with new values changes in place.
    func faces(_ face: some Hashable) -> some View {
        ZStack(alignment: .topLeading) { appears(Motion.fade).id(face) }
            .frame(maxWidth: .infinity, alignment: .topLeading)
    }
}

extension View {
    /// The `n`th part of what just landed: it rises from blur 80 ms after the one before (the prototype's `a-in`); nil:
    /// it was there already. A cross-fade under Reduce Motion.
    func arrives(after n: Int?) -> some View { modifier(Arriving(order: n)) }
}

private struct Arriving: ViewModifier {
    let order: Int?
    @State private var isIn = false
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    func body(content: Content) -> some View {
        content.modifier(Blurred(amount: order == nil || isIn ? 0 : 1))
            .blur(radius: order == nil || isIn || reduceMotion ? 0 : 6)
            .onAppear {
                guard let order, !isIn else { return }
                withAnimation(reduceMotion ? Motion.standard : Motion.turn.delay(0.12 + Double(order) * 0.08)) {
                    isIn = true
                }
            }
    }
}

/// What a thing arriving looks like at its start: faded and 8 pt below its place (`amount` 1), or as it is (0).
private struct Blurred: ViewModifier {
    let amount: Double

    func body(content: Content) -> some View {
        content.opacity(1 - amount).offset(y: amount * 8)
    }
}

/// The thinking line's words: muted, with a bright sweep across them every `shimmer` seconds (still under Reduce Motion).
struct ShimmerText: View {
    let text: Text
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    var body: some View {
        text.foregroundStyle(Palette.muted).overlay {
            if !reduceMotion {
                TimelineView(.animation) { context in
                    let t =
                        context.date.timeIntervalSinceReferenceDate.truncatingRemainder(dividingBy: Motion.shimmer)
                        / Motion.shimmer
                    let at = -0.3 + 1.6 * t
                    text.foregroundStyle(Palette.fg).mask {
                        LinearGradient(
                            stops: [
                                .init(color: .clear, location: at - 0.25), .init(color: .black, location: at),
                                .init(color: .clear, location: at + 0.25),
                            ], startPoint: .leading, endPoint: .trailing)
                    }
                }
            }
        }
    }
}

/// A row's wash: when `value` changes the row lights faintly and fades (`wash`), never on its first showing.
private struct Washes<Value: Equatable>: ViewModifier {
    let value: Value
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var level = 0.0

    func body(content: Content) -> some View {
        content
            .background(Palette.fg.opacity(level), in: .rect(cornerRadius: Metrics.Radius.block))
            .onChange(of: value) {
                guard !reduceMotion else { return }
                level = Motion.washLevel
                withAnimation(Motion.wash) { level = 0 }
            }
    }
}

extension View {
    /// Lights this view's place for a moment when `value` changes: how an item shows that its state changed.
    func washes(on value: some Equatable) -> some View { modifier(Washes(value: value)) }
}
