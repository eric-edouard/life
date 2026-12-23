import SwiftUI

/// The scene over "Let your computer reach you": his computer is stuck on a check, his phone shows it, one tap solves it
/// and Life carries on. One 9 s loop, drawn at the design's own times; under Reduce Motion it stands still, solved.
/// Windows' twin is `.reach` in `setup.css`.
struct ReachScene: View {
    @Environment(\.accessibilityReduceMotion) private var still
    @Environment(\.colorScheme) private var colorScheme
    @State private var opened = Date.now

    /// One beat: how far into the loop (0 to 1), and the value there.
    private typealias Beat = (at: Double, value: Double)
    private enum Beats {
        static let loop = 9.0
        /// Where the loop starts: the check just solved.
        static let lead = 5.6
        static let solved = 0.6
        static let phone: [Beat] = [(0, 0.35), (0.14, 0.35), (0.22, 1), (0.92, 1), (1, 0.35)]
        static let mini: [Beat] = [(0, 0), (0.20, 0), (0.28, 1), (0.92, 1), (1, 0)]
        static let tap: [Beat] = [(0, 0), (0.42, 0), (0.47, 0.35), (0.52, 0.35), (0.57, 0), (1, 0)]
        static let press: [Beat] = [(0, 1.5), (0.42, 1.5), (0.47, 1), (0.52, 0.8), (1, 0.8)]
        static let tick: [Beat] = [(0, 0), (0.51, 0), (0.55, 1), (0.94, 1), (1, 0)]
        static let stuck: [Beat] = [(0, 0), (0.04, 0), (0.09, 1), (0.50, 1), (0.54, 0), (1, 0)]
        static let done: [Beat] = [(0, 0), (0.56, 0), (0.61, 1), (0.94, 1), (1, 0)]
    }
    /// The drawing's own geometry, as the design draws it.
    private enum Look {
        static let height: CGFloat = 216
        static let macLeft: CGFloat = 0.08, macWidth: CGFloat = 0.54, phoneRight: CGFloat = 0.09
        static let macTop: CGFloat = 30, macHeight: CGFloat = 156, light: CGFloat = 7, lights: CGFloat = 5
        static let phoneTop: CGFloat = 22, phone = CGSize(width: 96, height: 176), phoneRadius: CGFloat = 20
        static let box: CGFloat = 20, miniBox: CGFloat = 14, miniRadius: CGFloat = 4
        static let checkRadius: CGFloat = 10, miniText: CGFloat = 9, phoneText: CGFloat = 9.5
        static let tap: CGFloat = 22, tapAt = CGPoint(x: 26, y: 69), rise: CGFloat = 5
        static let checkGap: CGFloat = 16
        static let lift = 0.05
    }

    var body: some View {
        TimelineView(.animation(minimumInterval: 1 / 30, paused: still)) { clock in
            let t = (clock.date.timeIntervalSince(opened) + Beats.lead) / Beats.loop
            scene(still ? Beats.solved : t - t.rounded(.down))
        }
        .frame(height: Look.height)
        .background(Brand.tile, in: RoundedRectangle(cornerRadius: Brand.block))
        .accessibilityElement(children: .ignore)
        .accessibilityAddTraits(.isImage)
        .accessibilityLabel(
            "A computer is stuck on a check. The phone shows it, one tap solves it, and Life carries on.")
    }

    private func value(_ beats: [Beat], _ t: Double) -> Double {
        guard let next = beats.firstIndex(where: { $0.at > t }), next > 0 else { return beats.last?.value ?? 0 }
        let (from, to) = (beats[next - 1], beats[next])
        let part = (t - from.at) / (to.at - from.at)
        return from.value + (to.value - from.value) * part * part * (3 - 2 * part)
    }

    private func scene(_ t: Double) -> some View {
        GeometryReader { space in
            let width = space.size.width
            mac(t)
                .frame(width: width * Look.macWidth, height: Look.macHeight, alignment: .topLeading)
                .background(sheet, in: RoundedRectangle(cornerRadius: Brand.control))
                .offset(x: width * Look.macLeft, y: Look.macTop)
            phone(t)
                .frame(width: Look.phone.width, height: Look.phone.height, alignment: .topLeading)
                .background(Brand.bg, in: RoundedRectangle(cornerRadius: Look.phoneRadius))
                .opacity(value(Beats.phone, t))
                .offset(x: width * (1 - Look.phoneRight) - Look.phone.width, y: Look.phoneTop)
        }
    }

    /// A sheet on the tile. In the dark, paper is nearly the tile's own colour: a little cream sets it apart.
    private var sheet: Color { colorScheme == .dark ? Brand.fg.opacity(Look.lift) : Brand.paper }

    private func mac(_ t: Double) -> some View {
        VStack(alignment: .leading, spacing: Brand.Spacing.none) {
            HStack(spacing: Look.lights) {
                ForEach(0..<3, id: \.self) { _ in
                    Circle().fill(Brand.tint).frame(width: Look.light, height: Look.light)
                }
            }
            .padding(.bottom, Look.checkGap)
            HStack(spacing: Brand.Spacing.row) {
                box(Look.box, Brand.Radius.small, Brand.TextSize.heading, t)
                Text("I’m not a robot").font(Brand.system(size: Brand.TextSize.heading, weight: .medium))
            }
            .padding(Brand.Spacing.m)
            .background(Brand.tile, in: RoundedRectangle(cornerRadius: Look.checkRadius))
            ZStack(alignment: .leading) {
                Text("Life needs you here").foregroundStyle(Brand.muted).opacity(value(Beats.stuck, t))
                Text("Table booked for 8:00").foregroundStyle(Brand.ok).opacity(value(Beats.done, t))
            }
            .font(Brand.sans(Brand.FontSize.small))
            .lineLimit(1)
            .padding(.top, Brand.Spacing.m)
        }
        .padding(Brand.Spacing.content)
    }

    private func phone(_ t: Double) -> some View {
        let mini = value(Beats.mini, t)
        return VStack(alignment: .leading, spacing: Look.miniText) {
            Text("Your computer needs you")
                .font(Brand.system(size: Look.phoneText))
                .fixedSize(horizontal: false, vertical: true)
                .padding(.horizontal, Brand.Spacing.optical)
            HStack(spacing: Brand.Spacing.compact) {
                box(Look.miniBox, Look.miniRadius, Look.miniText, t)
                Text("Not a robot").font(Brand.system(size: Look.miniText, weight: .medium))
            }
            .padding(.vertical, Look.miniText)
            .padding(.horizontal, Brand.Spacing.compact)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(sheet, in: RoundedRectangle(cornerRadius: Brand.Radius.compact))
        }
        .opacity(mini)
        .offset(y: (1 - mini) * Look.rise)
        .padding(.top, Brand.Spacing.l)
        .padding(.horizontal, Brand.Spacing.s)
        .overlay(alignment: .topLeading) {
            Circle().fill(Brand.fg)
                .frame(width: Look.tap, height: Look.tap)
                .scaleEffect(value(Beats.press, t))
                .opacity(value(Beats.tap, t))
                .position(Look.tapAt)
        }
    }

    private func box(_ size: CGFloat, _ radius: CGFloat, _ text: CGFloat, _ t: Double) -> some View {
        let shown = value(Beats.tick, t)
        return Text("✓").font(Brand.system(size: text, weight: .bold)).foregroundStyle(Brand.ok)
            .opacity(shown)
            .scaleEffect(0.6 + 0.4 * shown)
            .frame(width: size, height: size)
            .background(Brand.tint, in: RoundedRectangle(cornerRadius: radius))
    }
}
