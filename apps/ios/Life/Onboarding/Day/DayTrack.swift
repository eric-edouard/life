import LifeOnboarding
import LifeUI
import LifeWire
import SwiftUI

/// Setup's progress: the sun on its way over the day, a moon while it is night, and the hour under it.
struct DayTrack: View {
    let page: SetupPage
    let pages: [SetupPage]

    var body: some View {
        let part = DayArc.part(pages.firstIndex(of: page) ?? 0, of: pages.count)
        ZStack(alignment: .bottom) {
            GeometryReader { space in
                DayArc().stroke(Palette.tint, style: .init(lineWidth: Metrics.Day.track, lineCap: .round))
                DayArc().trim(from: 0, to: part)
                    .stroke(Palette.fg, style: .init(lineWidth: Metrics.Day.track, lineCap: .round))
                    .opacity(page.isAtNight ? Metrics.Opacity.dim : 1)
                DaySun(isAtNight: page.isAtNight, radius: Metrics.Day.sun)
                    .modifier(OnDayArc(part: part, size: space.size))
            }
            .compositingGroup()
            Text(page.time).font(.heading).monospacedDigit().foregroundStyle(Palette.muted)
                .contentTransition(.numericText())
        }
        .frame(width: Metrics.Day.trackWidth, height: Metrics.tapTarget)
        .motion(Motion.sun, value: part)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel("Setup, \(page.name)")
        .accessibilityValue("\((pages.firstIndex(of: page) ?? 0) + 1) of \(pages.count)")
    }
}

/// Keeps what it moves on the arc all the way, where a plain position would cut across it.
struct OnDayArc: ViewModifier, Animatable {
    var part: Double
    let size: CGSize

    nonisolated var animatableData: Double {
        get { part }
        set { part = newValue }
    }

    func body(content: Content) -> some View { content.position(DayArc.point(at: part, in: size)) }
}

/// The sun, or the moon at night, cut out of what it stands on: that is one `compositingGroup` with it.
struct DaySun: View {
    let isAtNight: Bool
    let radius: CGFloat

    var body: some View {
        ZStack {
            Circle().blendMode(.destinationOut).padding(-Metrics.Day.track)
            Moon().fill(Palette.fg).opacity(isAtNight ? 1 : 0)
            Circle().fill(Palette.fg).opacity(isAtNight ? 0 : 1)
        }
        .frame(width: radius * 2, height: radius * 2)
        .motion(Motion.sun, value: isAtNight)
    }
}

nonisolated struct Moon: Shape {
    func path(in rect: CGRect) -> Path {
        let radius = rect.width / 2
        let whole = Path(ellipseIn: rect)
        let bite = Path(ellipseIn: rect.offsetBy(dx: radius * 0.62, dy: -radius * 0.42))
        return whole.subtracting(bite)
    }
}

/// The whole day at the end: each moment on the arc, filled once on, and the sun a finger can move.
struct DayScrubber: View {
    let pages: [SetupPage]
    let isOn: (SetupPage) -> Bool
    @Binding var page: SetupPage

    var body: some View {
        let at = pages.firstIndex(of: page) ?? 0
        GeometryReader { space in
            DayArc().stroke(Palette.tint, style: .init(lineWidth: Metrics.Day.track, lineCap: .round))
            ForEach(Array(pages.enumerated()), id: \.element) { index, moment in
                Circle()
                    .strokeBorder(isOn(moment) ? Palette.fg : Palette.frame, lineWidth: Metrics.Day.dotLine)
                    .background { if isOn(moment) { Circle().fill(Palette.fg) } }
                    .background { Circle().blendMode(.destinationOut) }
                    .frame(width: Metrics.Day.dot, height: Metrics.Day.dot)
                    .position(DayArc.point(at: DayArc.part(index, of: pages.count), in: space.size))
            }
            DaySun(isAtNight: page.isAtNight, radius: Metrics.Day.bigSun)
                .modifier(OnDayArc(part: DayArc.part(at, of: pages.count), size: space.size))
            Color.clear.contentShape(.rect)
                .gesture(
                    DragGesture(minimumDistance: 0).onChanged { finger in
                        move(to: DayArc.index(at: finger.location.x, width: space.size.width, of: pages.count))
                    })
        }
        .compositingGroup()
        .frame(height: DayArc.box.height)
        .motion(Motion.sun, value: at)
        .haptic(.selection, trigger: page)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel("Time of day")
        .accessibilityValue("\(page.time), \(page.name), \(isOn(page) ? "on" : "off")")
        .accessibilityAdjustableAction { way in
            move(to: at + (way == .increment ? 1 : -1))
        }
    }

    private func move(to index: Int) {
        guard pages.indices.contains(index), pages[index] != page else { return }
        page = pages[index]
    }
}
