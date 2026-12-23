import LifeUI
import LifeWire
import PendantProtocol
import SwiftUI

/// A lock screen in the morning, and Life's notification dropping onto it.
struct DayLockPicture: View {
    /// Notifications are on: one arrives.
    var isOn = true

    var body: some View {
        VStack(spacing: Metrics.Spacing.xl) {
            Text(verbatim: "8:40").font(.settingsState).foregroundStyle(Color.white)
            if isOn {
                DayBeat(animation: Motion.drops.delay(0.5)) { hasLanded in
                    notice
                        .scaleEffect(hasLanded ? 1 : 0.94)
                        .opacity(hasLanded ? 1 : 0)
                        .offset(y: hasLanded ? 0 : -40)
                }
            }
        }
        .padding(.top, Metrics.Settings.lockTop)
        .padding(.horizontal, Metrics.Spacing.s)
        .frame(width: Metrics.Day.lockScreen, height: Metrics.Day.rays, alignment: .top)
        .background(
            LinearGradient(
                stops: [
                    .init(color: Palette.dawn[0], location: 0), .init(color: Palette.dawn[1], location: 0.6),
                    .init(color: Palette.dawn[2], location: 1),
                ], startPoint: .top, endPoint: .bottom), in: shape(Metrics.Settings.lockScreenRadius)
        )
        .padding([.horizontal, .top], Metrics.Settings.lockFrame)
        .background(Palette.frame, in: shape(Metrics.Settings.lockRadius))
        .mask {
            LinearGradient(
                stops: [.init(color: .black, location: 0.78), .init(color: .clear, location: 1)], startPoint: .top,
                endPoint: .bottom)
        }
        .dynamicTypeSize(.large)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(isOn ? "A notification from Life on the lock screen" : "A lock screen with nothing on it")
    }

    private var notice: some View {
        HStack(spacing: Metrics.Spacing.row) {
            Glyph(.life, size: Metrics.Spacing.l).foregroundStyle(Palette.notice)
                .frame(width: Metrics.Settings.mapIcon, height: Metrics.Settings.mapIcon)
                .background(Palette.noticeInk, in: .rect(cornerRadius: Metrics.Settings.bannerMarkRadius))
            VStack(alignment: .leading, spacing: Metrics.Spacing.zero) {
                Text("Leave now for the station").font(.lineStrong).foregroundStyle(Palette.noticeInk)
                Text("20 min with traffic").font(.line).foregroundStyle(Palette.noticeMuted)
            }
            Spacer(minLength: 0)
        }
        .padding(Metrics.Spacing.m)
        .background(Palette.notice, in: .rect(cornerRadius: Metrics.Settings.bannerRadius * 1.6))
    }

    private func shape(_ radius: CGFloat) -> some Shape {
        UnevenRoundedRectangle(topLeadingRadius: radius, topTrailingRadius: radius, style: .continuous)
    }
}

/// The computer's memory, and a locked copy of it in the cloud.
struct BackupPicture: View {
    let isOn: Bool
    private static let box = CGSize(width: 353, height: 250)

    var body: some View {
        DayDrawing(box: Self.box, label: "A locked copy in the cloud") { context in
            func disc(_ x: Double, _ y: Double, _ radius: Double, _ color: Color) {
                context.fill(
                    Path(ellipseIn: CGRect(x: x - radius, y: y - radius, width: radius * 2, height: radius * 2)),
                    with: .color(color))
            }
            for dot in 0..<3 {
                disc(190 + Double(dot) * 14, 140, 4, Palette.fg.opacity(isOn ? 1 : Metrics.Opacity.earlier))
            }
            context.translateBy(x: 236, y: 74)
            disc(28, 72, 26, Palette.line)
            disc(58, 48, 34, Palette.line)
            disc(98, 68, 30, Palette.line)
            context.fill(Path(CGRect(x: 28, y: 60, width: 70, height: 38)), with: .color(Palette.line))
            let ink = GraphicsContext.Shading.color(isOn ? Palette.ok : Palette.fg)
            context.fill(
                Path(roundedRect: CGRect(x: 46, y: 60, width: 27, height: 20), cornerRadius: 4.5, style: .continuous),
                with: ink)
            let shackle = Path { path in
                path.move(to: CGPoint(x: 52.3, y: 61))
                path.addLine(to: CGPoint(x: 52.3, y: 55))
                path.addArc(
                    center: CGPoint(x: 59.5, y: 55), radius: 7.2, startAngle: .degrees(180), endAngle: .degrees(360),
                    clockwise: false)
                path.addLine(to: CGPoint(x: 66.7, y: 61))
            }
            context.stroke(shackle, with: ink, style: .init(lineWidth: 3.6, lineCap: .round))
        }
        .overlay {
            GeometryReader { space in
                let one = space.size.width / Self.box.width
                LaptopPicture(screen: .memory).frame(width: 172 * one).offset(x: 4 * one, y: 92 * one)
            }
        }
        .accessibilityElement(children: .ignore)
        .accessibilityLabel("A locked copy in the cloud")
    }
}

/// The pendant worn: it swings in from above, and its light answers at once.
struct WornPendantPicture: View {
    let light: Double
    var isSquare = false
    /// It just worked: one ripple in its light's own colour.
    var isConnected = false

    var body: some View {
        DayBeat(animation: Motion.standard) { hasLanded in
            PendantPicture(light: light, isHanging: true, isSquare: isSquare)
                .overlay {
                    GeometryReader { space in
                        let one = space.size.width / 120
                        Ripple(isSquare ? Palette.fg : Palette.ai, once: isConnected)
                            .frame(width: 84 * one)
                            .aspectRatio(1, contentMode: .fit)
                            .position(x: 60 * one, y: 206 * one)
                    }
                }
                .swingsIn(trigger: hasLanded)
        }
        .frame(maxWidth: Metrics.Settings.finishLaptop / 2)
        .motion(Motion.onboardingStep, value: light)
    }
}

/// A pendant's face alone, or where one would be.
struct PendantFace: View {
    let kind: DeviceKind

    var body: some View {
        DayDrawing(box: CGSize(width: 76, height: 76), label: kind == .omi ? "Omi" : "Limitless") { context in
            func plate(_ rect: CGRect, _ radius: Double, _ color: Color) {
                context.fill(Path(roundedRect: rect, cornerRadius: radius, style: .continuous), with: .color(color))
            }
            func disc(_ radius: Double, _ color: Color) {
                context.fill(
                    Path(ellipseIn: CGRect(x: 38 - radius, y: 38 - radius, width: radius * 2, height: radius * 2)),
                    with: .color(color))
            }
            switch kind {
            case .omi:
                disc(36, Palette.frame)
                disc(31, Palette.line)
                disc(7, Palette.fg)
            case .limitless:
                plate(CGRect(x: 6, y: 4, width: 64, height: 68), 17, Palette.frame)
                plate(CGRect(x: 11, y: 9, width: 54, height: 58), 13, Palette.line)
                plate(CGRect(x: 26, y: 54, width: 24, height: 5), 2.5, Palette.fg)
            }
        }
    }
}

/// The three to pick from, each hung where it is worn: no pendant is an empty place on the same line.
struct PendantPicks: View {
    let pick: (DeviceKind?) -> Void

    var body: some View {
        HStack(spacing: Metrics.Spacing.s) {
            one("Omi", .omi)
            one("Limitless", .limitless)
            one("No pendant", nil)
        }
    }

    private func one(_ title: String, _ kind: DeviceKind?) -> some View {
        Button {
            pick(kind)
        } label: {
            VStack(spacing: Metrics.Spacing.m) {
                ZStack {
                    if let kind {
                        PendantPicture(light: 1, isHanging: true, isSquare: kind == .limitless)
                    } else {
                        DayDrawing(box: CGSize(width: 120, height: 268), label: "") { context in
                            context.stroke(
                                Path(ellipseIn: CGRect(x: 25, y: 171, width: 70, height: 70)),
                                with: .color(Palette.frame),
                                style: .init(lineWidth: 3, lineCap: .round, dash: [3, 9]))
                        }
                    }
                }
                .frame(maxHeight: Metrics.Day.picture)
                Text(title).font(.rowTitle).foregroundStyle(Palette.fg)
            }
            .frame(maxWidth: .infinity)
            .contentShape(.rect)
        }
        .buttonStyle(SpringPressStyle(pressedScale: 0.97))
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(title)
        .accessibilityAddTraits(.isButton)
        .accessibilityIdentifier(
            kind.map { AID.dayMoment($0 == .omi ? "omi" : "limitless") } ?? AID.dayQuiet)
    }
}
