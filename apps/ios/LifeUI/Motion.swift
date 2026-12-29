import LifeWire
import SwiftUI

/// Named motion. Under Reduce Motion, apply these through `motion(_:value:)` so changes land without movement.
public enum Motion {
    /// State changes in place: selection, a badge changing, the summary expanding.
    public static let standard = Animation.smooth(duration: 0.3)
    /// The keyboard's own curve (UIKit's keyboard spring): what moves with the keyboard (the composer taking its stacked
    /// shape, the thread keeping its bottom) moves as one with it, never on a curve of its own.
    public static let keyboard = Animation.interpolatingSpring(mass: 3, stiffness: 1000, damping: 500)
    /// The room the keyboard takes, resized by its own notice: as fast as iOS 27's keys (measured frame by frame, 25 Dec
    /// 2026), so a field stays over them.
    public static let keyboardRoom = Animation.spring(response: 0.21, dampingFraction: 1)
    /// Something arriving: the selection bar, a card appearing.
    public static let rise = Animation.spring(duration: 0.35, bounce: 0.12)
    /// A reaction landing on a bubble: a quick, springy pop, as a message reaction does.
    public static let react = Animation.spring(duration: 0.4, bounce: 0.45)
    /// Turn by turn's spring (the prototype's `--spring`): his words rising, shrinking to a caption, an answer landing.
    public static let turn = Animation.spring(duration: 0.62, bounce: 0.2)
    /// A toast coming, going, making room or changing its words.
    public static let toast = Animation.spring(duration: 0.5, bounce: 0.18)
    /// A toast let go of by the finger, going on at its `speed` (ways to its end per second).
    public static func toastLetGo(speed: Double) -> Animation {
        .interpolatingSpring(duration: 0.4, bounce: 0.2, initialVelocity: speed)
    }
    /// Something going: fades and moves 8 pt the way it came.
    public static let leave = Animation.easeIn(duration: leaving)
    private static let leaving: TimeInterval = 0.2
    /// A bar giving way to his field (the compact tabs on focus): gone before the keyboard rises.
    public static let yields = Animation.easeOut(duration: 0.1)
    /// A row or group that comes or goes: enters with `rise`, leaves with `leave`; `.identity` under Reduce Motion.
    public static let appears = AnyTransition.asymmetric(
        insertion: .opacity.combined(with: .offset(y: -8)).animation(rise),
        removal: .opacity.combined(with: .offset(y: -8)).animation(leave))
    /// One state of a screen taking another's place where it stood (a first load giving way to a notice): the old fades
    /// out first, then the new fades in, neither moving, so the two never show over each other.
    public static let replaces = AnyTransition.asymmetric(
        insertion: .opacity.animation(follows), removal: .opacity.animation(leave))
    /// What comes once something left (`leave`): `standard`, begun when the old is gone.
    public static let follows = standard.delay(leaving)
    /// One step of a guided flow giving way to the next (one voice to name, then the next): the old leaves to the
    /// left first, then the new comes in from the right, so the two never show over each other.
    public static let nextStep = AnyTransition.asymmetric(
        insertion: .opacity.combined(with: .offset(x: 24)).animation(rise.delay(leaving)),
        removal: .opacity.combined(with: .offset(x: -24)).animation(leave))
    /// A cross-fade (`standard`), carrying its own animation: what every transition becomes under Reduce Motion, where
    /// `motion(_:value:)` gives none, and the way a read's faces change.
    public static let fade = AnyTransition.opacity.animation(standard)
    /// Fades in without an outgoing fade, so collapsing rows never overlap sections moving up beneath them.
    public static let fadeInOnly = AnyTransition.asymmetric(insertion: fade, removal: .identity)
    /// What makes room for itself over words that stay (the field's bar): the room opens first, then it fades in, so it is
    /// never drawn over them; gone at once, as the room closes.
    public static let settlesIn = AnyTransition.asymmetric(
        insertion: .opacity.animation(follows), removal: .identity)
    /// Something landing in the thread (a row, one of Life's blocks): rises 8 pt from blur, as the prototype's `rise`;
    /// leaves with `leave`. A cross-fade under Reduce Motion (`appears`).
    public static let arrives = AnyTransition.modifier(
        active: Blurred(amount: 1), identity: Blurred(amount: 0)
    ).animation(rise)
    /// A list row that rises from blur on insertion and vanishes immediately on collapse so sections returning below
    /// never overlap outgoing rows.
    public static let arrivesRow = AnyTransition.asymmetric(insertion: arrives, removal: .identity)
    /// A face landing where a voice was unknown: it pops into its disc.
    public static let lands = AnyTransition.scale(scale: 0.6).combined(with: .opacity).animation(react)
    /// One run of light along the path sound is taking (the Pendant's page).
    public static let soundRun: TimeInterval = 1.4
    /// A row's wash on a change of state: it lights and fades, so the eye finds what changed.
    public static let wash = Animation.easeOut(duration: 1.4)
    static let washLevel = 0.1
    /// One sweep of the thinking line's shimmer.
    public static let shimmer: TimeInterval = 2
    /// One unhurried pass across the whole Ask Life activity.
    public static let askShimmer: TimeInterval = 3
    /// The one pass a Live Activity makes for each step: iOS allows two seconds at most.
    public static let lockScreenShimmer: TimeInterval = 1.6
    /// One breath of the lit lens.
    public static let pulse: TimeInterval = 2.4
    /// The lit lens breathing: half a pulse each way, forever.
    public static let breath = Animation.easeInOut(duration: pulse / 2).repeatForever()
    /// Interactive pull-and-return springs (`SwipeToReply`), dictation hold scale, and level bars moving.
    public static let thumbFollows = Animation.interactiveSpring(duration: 0.2)
    public static let thumbHome = Animation.spring(duration: 0.4, bounce: 0.25)
    public static let thumbGrows = Animation.spring(duration: 0.3, bounce: 0.2)
    public static let level = Animation.easeOut(duration: 0.12)
    /// "Hey Life"'s mark (`HeyLifeMark`): changing form from one state to the next, none thrown so no bounce; its
    /// bars following the pendant's level, which comes about once a second, so slower than dictation's; and its line
    /// writing while his words are written down.
    public static let morph = Animation.smooth(duration: 0.4)
    public static let pendantLevel = Animation.smooth(duration: 0.35)
    public static let writes = Animation.easeInOut(duration: 1.6).repeatForever(autoreverses: false)
    /// A drafted part's shadow going once it is sent.
    static let undrafted = Animation.easeOut(duration: 0.2)
    /// Brand L launch splash: smooth critical-damped scale-down + fade-out onto the canvas.
    public static let splashDismiss = Animation.smooth(duration: 0.36)
    /// Full-screen onboarding cinematic stage choreography: critically damped, zero overshoot.
    public static let onboardingStep = Animation.smooth(duration: 0.42)
    public static let onboardingExit = Animation.easeIn(duration: 0.20)
    public static let onboardingEnter = Animation.smooth(duration: 0.44)
    public static let onboardingButton = Animation.smooth(duration: 0.30)
    public static let onboardingApproved = Animation.smooth(duration: 0.38)
    public static let allSetBloom = Animation.smooth(duration: 0.72)
    /// Tactile action pill & setup-row motion tokens.
    public static let pillPress = Animation.spring(duration: 0.22, bounce: 0.2)
    public static let pillLoading = Animation.spring(duration: 0.34, bounce: 0.14)
    public static let pillApproved = Animation.spring(duration: 0.44, bounce: 0.28)
    public static let pillIdle = Animation.spring(duration: 0.36, bounce: 0.12)
}

extension Motion {
    /// Weeks of the past lighting up as a longer range is chosen: slow enough to be seen, no bounce.
    public static let fills = Animation.smooth(duration: 0.7)
}

extension Motion {
    /// Setup's sun going on to its next moment of the day.
    public static let sun = Animation.smooth(duration: 0.9)
    /// Words exchanged on a page that stays: the old are gone before the new come, never both at once.
    public static let words = AnyTransition.asymmetric(
        insertion: AnyTransition(.blurReplace).animation(onboardingEnter.delay(leaving)),
        removal: AnyTransition(.blurReplace).animation(onboardingExit))

    /// `withAnimation` that changes at once under Reduce Motion (then runs `completion` at once): the one way to
    /// animate a state change from code.
    public static func animate(
        _ animation: Animation = standard, _ change: () -> Void, completion: @escaping () -> Void = {}
    ) {
        if UIAccessibility.isReduceMotionEnabled {
            change()
            completion()
        } else {
            withAnimation(animation, change, completion: completion)
        }
    }
}

extension View {
    /// `animation(_:value:)` that becomes an instant change under Reduce Motion.
    public func motion(_ animation: Animation?, value: some Equatable) -> some View {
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
    let reduced: AnyTransition

    func body(content: Content) -> some View {
        content.transition(reduceMotion ? reduced : transition)
    }
}

extension View {
    /// How a view comes and goes (`Motion.appears` for a row or group), a cross-fade under Reduce Motion: the one way to
    /// give a view a transition.
    public func appears(_ transition: AnyTransition = Motion.appears, reduced: AnyTransition = Motion.fade)
        -> some View
    {
        modifier(Appears(transition: transition, reduced: reduced))
    }

    /// A view whose face changes with `face` (a sheet's phase, an action's state): the old face fades out as the new
    /// fades in, as a read's faces do; the same face with new values changes in place.
    public func faces(_ face: some Hashable) -> some View {
        ZStack(alignment: .topLeading) { appears(Motion.fade).id(face) }
            .frame(maxWidth: .infinity, alignment: .topLeading)
    }
}

extension View {
    /// The `n`th part of what just landed: it rises from blur 80 ms after the one before (the prototype's `a-in`); nil:
    /// it was there already. A cross-fade under Reduce Motion.
    @ViewBuilder public func arrives(after n: Int?) -> some View {
        if let n {
            modifier(Arriving(order: n))
        } else {
            self
        }
    }
}

extension View {
    /// Hidden for `delay` seconds, then faded in, under Reduce Motion too (a fade moves nothing); at once with none left.
    public func fadesIn(after delay: TimeInterval) -> some View { modifier(FadingIn(delay: delay)) }
}

private struct FadingIn: ViewModifier {
    let delay: TimeInterval
    @State private var isIn = false

    func body(content: Content) -> some View {
        content.opacity(isIn ? 1 : 0)
            .onAppear { withAnimation(delay > 0 ? Motion.standard.delay(delay) : nil) { isIn = true } }
    }
}

private struct Arriving: ViewModifier {
    let order: Int?
    @State private var isIn = false
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    func body(content: Content) -> some View {
        content.modifier(Blurred(amount: order == nil || isIn ? 0 : 1, moves: !reduceMotion))
            .blur(radius: order == nil || isIn || reduceMotion ? 0 : 6)
            .onAppear {
                guard let order, !isIn else { return }
                withAnimation(reduceMotion ? Motion.follows : Motion.turn.delay(0.12 + Double(order) * 0.08)) {
                    isIn = true
                }
            }
    }
}

/// What a thing arriving looks like at its start: faded and 8 pt below its place (`amount` 1), or as it is (0).
private struct Blurred: ViewModifier {
    let amount: Double
    /// False under Reduce Motion: it only fades.
    var moves = true

    func body(content: Content) -> some View {
        content.opacity(1 - amount).offset(y: moves ? amount * 8 : 0)
    }
}

/// Muted content with a bright sweep across it every `duration` seconds (still under Reduce Motion).
public struct Shimmer<Content: View>: View {
    private let duration: TimeInterval
    private let content: Content

    public init(duration: TimeInterval = Motion.shimmer, @ViewBuilder content: () -> Content) {
        self.duration = duration
        self.content = content()
    }
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    public var body: some View {
        content.foregroundStyle(Palette.muted).overlay {
            if !reduceMotion {
                TimelineView(.animation) { context in
                    let t =
                        context.date.timeIntervalSinceReferenceDate.truncatingRemainder(dividingBy: duration)
                        / duration
                    let at = -0.3 + 1.6 * t
                    content.accessibilityHidden(true).foregroundStyle(Palette.fg).mask {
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

/// The thinking line's words: muted, with a bright sweep across them every `shimmer` seconds (still under Reduce Motion).
public struct ShimmerText: View {
    public let text: Text
    private let duration: TimeInterval
    public init(text: Text, duration: TimeInterval = Motion.shimmer) {
        self.text = text
        self.duration = duration
    }

    public var body: some View {
        Shimmer(duration: duration) { text }
    }
}

/// A row's wash: when `value` changes the row lights faintly and fades (`wash`), never on its first showing.
private struct Washes<Value: Equatable>: ViewModifier {
    let value: Value
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var level = 0.0

    func body(content: Content) -> some View {
        content
            .card(Palette.fg.opacity(level))
            .onChange(of: value) {
                guard !reduceMotion else { return }
                level = Motion.washLevel
                withAnimation(Motion.wash) { level = 0 }
            }
    }
}

extension View {
    /// Lights this view's place for a moment when `value` changes: how an item shows that its state changed.
    public func washes(on value: some Equatable) -> some View { modifier(Washes(value: value)) }
}

// The existing onboarding choreography, named once and injected into Kit's replayable machine.
extension Motion {
    public static let onboardingTimings: [OnboardingBeat: Duration] = [
        .initialReveal: .milliseconds(30), .stageExit: .milliseconds(280),
        .stageHidden: .milliseconds(25), .stageSettle: .milliseconds(360),
    ]
}

/// How floating glass comes and goes (a toast from the top, the way back to the newest message from the bottom): its glass forms and
/// dissolves by itself, never a faded pane, as it settles the last few points into place from `edge`, or leaves that
/// way. Give it with `appears` (a cross-fade under Reduce Motion) on `Motion.toast`.
public struct GlassTravel: Transition {
    public let edge: VerticalEdge
    public init(edge: VerticalEdge) { self.edge = edge }

    public func body(content: Content, phase: TransitionPhase) -> some View {
        let away: CGFloat = edge == .top ? -16 : 16
        return
            content
            .offset(y: phase.isIdentity ? 0 : away)
            .scaleEffect(phase.isIdentity ? 1 : 0.94, anchor: edge == .top ? .top : .bottom)
            .opacity(phase.isIdentity ? 1 : 0)
    }
}

// The beats of setup's pictures, each played once as its page arrives.
extension Motion {
    /// The notification dropping onto the lock screen, and a voice's rays blooming.
    public static let drops = Animation.timingCurve(0.22, 1, 0.36, 1, duration: 0.62)
    public static let blooms = Animation.timingCurve(0.22, 1, 0.36, 1, duration: 0.6)
    /// One picture after the other in the same place, never both at once.
    public static let nextPicture = AnyTransition.asymmetric(
        insertion: .opacity.animation(onboardingEnter.delay(0.18)), removal: .opacity.animation(onboardingExit))
}

private struct Swing {
    var offset = 0.0
    var angle = 0.0
    var opacity = 1.0
}

private struct SwingsIn: ViewModifier {
    let trigger: Bool

    func body(content: Content) -> some View {
        content.keyframeAnimator(initialValue: Swing(), trigger: trigger) { view, swing in
            view.rotationEffect(.degrees(swing.angle), anchor: .top).offset(y: swing.offset).opacity(swing.opacity)
        } keyframes: { _ in
            KeyframeTrack(\.offset) {
                MoveKeyframe(-46)
                CubicKeyframe(0, duration: 0.48)
            }
            KeyframeTrack(\.angle) {
                MoveKeyframe(7)
                CubicKeyframe(-5, duration: 0.48)
                CubicKeyframe(3.2, duration: 0.44)
                CubicKeyframe(-1.8, duration: 0.4)
                CubicKeyframe(0.8, duration: 0.4)
                CubicKeyframe(0, duration: 0.48)
            }
            KeyframeTrack(\.opacity) {
                MoveKeyframe(0)
                LinearKeyframe(1, duration: 0.31)
            }
        }
    }
}

private struct RippleRing {
    var scale = 1.0
    var opacity = 0.0
}

/// Two rings going out once from what just worked, in its own colour. Still under Reduce Motion.
public struct Ripple: View {
    let color: Color
    let hasWorked: Bool
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var times = 0

    public init(_ color: Color, once hasWorked: Bool) { (self.color, self.hasWorked) = (color, hasWorked) }

    public var body: some View {
        ZStack {
            ring(width: 3, after: 0)
            ring(width: 2, after: 0.17)
        }
        .onChange(of: hasWorked) { if hasWorked, !reduceMotion { times += 1 } }
        .allowsHitTesting(false)
        .accessibilityHidden(true)
    }

    private func ring(width: CGFloat, after: Double) -> some View {
        Circle().stroke(color, lineWidth: width)
            .keyframeAnimator(initialValue: RippleRing(), trigger: times) { view, ring in
                view.scaleEffect(ring.scale).opacity(ring.opacity)
            } keyframes: { _ in
                KeyframeTrack(\.scale) {
                    MoveKeyframe(0.8)
                    LinearKeyframe(0.8, duration: after)
                    CubicKeyframe(2.3, duration: 1.1)
                }
                KeyframeTrack(\.opacity) {
                    MoveKeyframe(0)
                    LinearKeyframe(0, duration: after)
                    MoveKeyframe(0.9)
                    LinearKeyframe(0, duration: 1.1)
                }
            }
    }
}

extension View {
    /// Hung from its top, it drops in and swings until it is still, each time `trigger` changes.
    public func swingsIn(trigger: Bool) -> some View { modifier(SwingsIn(trigger: trigger)) }
}
