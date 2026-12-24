import LifeUI
import SwiftUI

/// How the drawn lock screen stands through an unlock (Unlock from iPhone, the drawing's `ulPic`).
struct LockFace: Equatable {
    var isOpen = false
    /// The key is in: the keyhole is a slot.
    var isSlot = false
    var isDimmed = false
    /// The password may still sit in the field: its dots, in flag.
    var isTyped = false
    /// Grows at each refused password: the keyhole says no.
    var refusals = 0
}

/// The computer: Life's mark or a lock on its screen, the memory it holds as dots, its desktop, or a dark screen.
struct LaptopPicture: View {
    enum Screen { case life, memory, dark, locked, desktop, blank }

    var screen = Screen.life
    var lock = LockFace()

    static let box = CGSize(width: 200, height: 132)
    /// Its screen in `box`, where a real one is drawn (`ComputerStill`).
    static let glass = CGRect(x: 25, y: 7, width: 150, height: 98)
    static let glassRadius = 5.0
    private static let dots = [0.35, 0.9, 0.6, 1, 0.5]

    var body: some View {
        Canvas { context, size in
            context.scaleBy(x: size.width / Self.box.width, y: size.height / Self.box.height)
            func fill(_ rect: CGRect, _ radius: Double, _ color: Color) {
                context.fill(
                    Path(roundedRect: rect, cornerRadius: radius, style: .continuous), with: .color(color))
            }
            fill(CGRect(x: 18, y: 0, width: 164, height: 112), 11, Palette.frame)
            fill(Self.glass, Self.glassRadius, screen == .dark ? .black : Palette.paper)
            if screen == .memory {
                for index in 0..<84 {
                    let center = CGPoint(
                        x: 36 + Double(index % 14) * 9.85, y: 20 + Double(index / 14) * 14.5)
                    context.fill(
                        Path(ellipseIn: CGRect(x: center.x - 2.7, y: center.y - 2.7, width: 5.4, height: 5.4)),
                        with: .color(Palette.fg.opacity(Self.dots[index * 7 % 5])))
                }
            }
            let base = UnevenRoundedRectangle(
                topLeadingRadius: 4, bottomLeadingRadius: 14, bottomTrailingRadius: 14, topTrailingRadius: 4)
            context.fill(
                base.path(in: CGRect(x: 0, y: 114, width: 200, height: 16)), with: .color(Palette.line))
        }
        .aspectRatio(Self.box, contentMode: .fit)
        .overlay {
            GeometryReader { space in
                if screen == .life {
                    Glyph(.life, size: space.size.width * 0.24).foregroundStyle(Palette.fg)
                        .position(x: space.size.width / 2, y: space.size.height * 0.425)
                } else if screen == .locked || screen == .desktop {
                    LockGlass(face: screen == .desktop ? LockFace(isOpen: true) : lock)
                        .frame(width: Self.box.width, height: Self.box.height)
                        .scaleEffect(space.size.width / Self.box.width, anchor: .topLeading)
                }
            }
        }
        .accessibilityHidden(true)
    }
}

/// The lock screen on the drawn glass, in the picture's own units: a made-up wallpaper and the lock over it. Only the
/// computer's own answer opens it.
private struct LockGlass: View {
    let face: LockFace

    var body: some View {
        ZStack(alignment: .topLeading) {
            RoundedRectangle(cornerRadius: LaptopPicture.glassRadius, style: .continuous)
                .fill(
                    LinearGradient(
                        stops: zip(Palette.wallpaper, [0, 0.55, 1]).map { Gradient.Stop(color: $0, location: $1) },
                        startPoint: .topLeading, endPoint: .bottomTrailing)
                )
                .opacity(face.isOpen ? 1 : face.isDimmed ? 0.12 : 0.35)
                .place(LaptopPicture.glass)
            lock.opacity(face.isOpen ? 0 : face.isDimmed ? 0.4 : 1)
            if face.isTyped && !face.isOpen { typed }
        }
        .frame(width: LaptopPicture.box.width, height: LaptopPicture.box.height, alignment: .topLeading)
        .motion(Motion.standard, value: face)
    }

    private var lock: some View {
        ZStack(alignment: .topLeading) {
            Path { path in
                path.move(to: CGPoint(x: 87, y: 50))
                path.addLine(to: CGPoint(x: 87, y: 39))
                path.addArc(
                    center: CGPoint(x: 100, y: 39), radius: 13, startAngle: .degrees(180), endAngle: .degrees(0),
                    clockwise: false)
                path.addLine(to: CGPoint(x: 113, y: 50))
            }
            .stroke(Palette.fg, style: StrokeStyle(lineWidth: 6, lineCap: .round))
            RoundedRectangle(cornerRadius: 8, style: .continuous).fill(Palette.fg)
                .place(CGRect(x: 77, y: 49, width: 46, height: 35))
            keyhole
        }
    }

    private var keyhole: some View {
        ZStack(alignment: .topLeading) {
            Group {
                Circle().fill(Palette.paper).place(CGRect(x: 95.8, y: 58.8, width: 8.4, height: 8.4))
                RoundedRectangle(cornerRadius: 2).fill(Palette.paper)
                    .place(CGRect(x: 98, y: 63, width: 4, height: 11))
            }
            .opacity(face.isSlot ? 0 : 1)
            RoundedRectangle(cornerRadius: 3).fill(Palette.paper).place(CGRect(x: 97, y: 57, width: 6, height: 19))
                .opacity(face.isSlot ? 1 : 0)
        }
        .frame(width: LaptopPicture.box.width, height: LaptopPicture.box.height, alignment: .topLeading)
        // The slot shows as the key gets there.
        .animation(.easeIn(duration: 0.12).delay(face.isSlot ? 0.4 : 0), value: face.isSlot)
        .keyframeAnimator(initialValue: 0.0, trigger: face.refusals) { hole, degrees in
            // Around the middle of the hole, (100, 66).
            hole.rotationEffect(.degrees(degrees), anchor: UnitPoint(x: 0.5, y: 0.5))
        } keyframes: { _ in
            CubicKeyframe(16, duration: 0.08)
            CubicKeyframe(0, duration: 0.08)
            CubicKeyframe(16, duration: 0.08)
            CubicKeyframe(0, duration: 0.08)
        }
    }

    private var typed: some View {
        ZStack(alignment: .topLeading) {
            Capsule().fill(Palette.line).place(CGRect(x: 66, y: 88, width: 68, height: 13))
            ForEach(0..<6, id: \.self) { index in
                Circle().fill(Palette.flag)
                    .place(CGRect(x: 76.5 + Double(index) * 8.4, y: 92, width: 5, height: 5))
            }
        }
    }
}

extension View {
    /// At this rectangle of a drawing's own units, from its top left.
    fileprivate func place(_ rect: CGRect) -> some View {
        frame(width: rect.width, height: rect.height).offset(x: rect.minX, y: rect.minY)
    }
}
