import LifeReadState
import LifeUI
import LifeWire
import SwiftUI

/// Which computer shape is drawn wherever a laptop stands (`LaptopPicture`, `GraphicsContext.laptop`).
enum ComputerShape: Equatable, Sendable {
    case laptop
    case mini(hasScreen: Bool)
}

extension SettingsView.HostComputer {
    var computerShape: ComputerShape {
        shape == .mini ? .mini(hasScreen: hasScreen != false) : .laptop
    }
}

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
    /// Nil reads the paired computer's shape from `SettingsView` (defaulting to `.laptop`).
    var shape: ComputerShape?
    /// Laptop lid shut when asleep or offline (Pick #1); ignored for minis.
    var isShutLid = false
    /// Two calm bars on screen when paused (Pick #3).
    var isPaused = false
    /// Dimmed body when a mini is asleep or offline.
    var isDimmed = false
    @Environment(ReadStore<SettingsView>.self) private var settings: ReadStore<SettingsView>?

    static let box = CGSize(width: 200, height: 132)
    /// Its screen in `box`, where a real one is drawn (`ComputerStill`).
    static let glass = CGRect(x: 25, y: 7, width: 150, height: 98)
    static let glassRadius = 5.0
    private static let dots = [0.35, 0.9, 0.6, 1, 0.5]

    static func glass(for shape: ComputerShape) -> CGRect? {
        switch shape {
        case .laptop: glass
        case .mini(hasScreen: true): CGRect(x: 15, y: 7, width: 170, height: 98)
        case .mini(hasScreen: false): nil
        }
    }

    private var resolvedShape: ComputerShape {
        shape ?? settings?.value?.hostComputer?.computerShape ?? .laptop
    }

    var body: some View {
        let current = resolvedShape
        Canvas { context, size in
            context.scaleBy(x: size.width / Self.box.width, y: size.height / Self.box.height)
            switch current {
            case .laptop: drawLaptop(in: context)
            case .mini(hasScreen: true): drawMiniWithScreen(in: context)
            case .mini(hasScreen: false): drawMiniAlone(in: context)
            }
        }
        .aspectRatio(Self.box, contentMode: .fit)
        .opacity(isDimmed ? 0.52 : 1)
        .overlay {
            if let glassRect = Self.glass(for: current), !(current == .laptop && isShutLid) {
                GeometryReader { space in
                    if isPaused {
                        HStack(spacing: space.size.width * 0.03) {
                            RoundedRectangle(cornerRadius: 2).fill(Palette.muted)
                                .frame(width: space.size.width * 0.032, height: space.size.height * 0.16)
                            RoundedRectangle(cornerRadius: 2).fill(Palette.muted)
                                .frame(width: space.size.width * 0.032, height: space.size.height * 0.16)
                        }
                        .position(x: space.size.width / 2, y: space.size.height * 0.425)
                    } else if screen == .life {
                        Glyph(.life, size: space.size.width * 0.24).foregroundStyle(Palette.fg)
                            .position(x: space.size.width / 2, y: space.size.height * 0.425)
                    } else if screen == .locked || screen == .desktop {
                        LockGlass(face: screen == .desktop ? LockFace(isOpen: true) : lock, glass: glassRect)
                            .frame(width: Self.box.width, height: Self.box.height)
                            .scaleEffect(space.size.width / Self.box.width, anchor: .topLeading)
                    }
                }
            }
        }
        .accessibilityHidden(true)
    }

    private func fill(_ context: GraphicsContext, _ rect: CGRect, _ radius: Double, _ color: Color) {
        context.fill(Path(roundedRect: rect, cornerRadius: radius, style: .continuous), with: .color(color))
    }

    private func drawMemoryDots(in context: GraphicsContext) {
        guard screen == .memory else { return }
        for index in 0..<84 {
            let center = CGPoint(x: 36 + Double(index % 14) * 9.85, y: 20 + Double(index / 14) * 14.5)
            context.fill(
                Path(ellipseIn: CGRect(x: center.x - 2.7, y: center.y - 2.7, width: 5.4, height: 5.4)),
                with: .color(Palette.fg.opacity(Self.dots[index * 7 % 5])))
        }
    }

    private func drawLaptop(in context: GraphicsContext) {
        if isShutLid {
            fill(context, CGRect(x: 18, y: 100, width: 164, height: 12), 5, Palette.frame)
        } else {
            fill(context, CGRect(x: 18, y: 0, width: 164, height: 112), 11, Palette.frame)
            fill(context, Self.glass, Self.glassRadius, screen == .dark ? .black : Palette.paper)
            drawMemoryDots(in: context)
        }
        let base = UnevenRoundedRectangle(
            topLeadingRadius: 4, bottomLeadingRadius: 14, bottomTrailingRadius: 14, topTrailingRadius: 4)
        context.fill(base.path(in: CGRect(x: 0, y: 114, width: 200, height: 16)), with: .color(Palette.line))
    }

    private func drawMiniWithScreen(in context: GraphicsContext) {
        fill(context, CGRect(x: 86, y: 104, width: 28, height: 22), 0, Palette.line)
        fill(context, CGRect(x: 62, y: 124, width: 76, height: 6), 3, Palette.line)
        fill(context, CGRect(x: 8, y: 0, width: 184, height: 112), 10, Palette.frame)
        fill(context, CGRect(x: 15, y: 7, width: 170, height: 98), 4.5, screen == .dark ? .black : Palette.paper)
        drawMemoryDots(in: context)
        // Cutout separates the mini cleanly from the screen's corner.
        fill(context, CGRect(x: 139, y: 101, width: 60, height: 31), 10, Palette.bg)
        fill(context, CGRect(x: 142, y: 104, width: 54, height: 26), 7.27, Palette.faint)
        fill(context, CGRect(x: 151.35, y: 118.56, width: 5.19, height: 2.49), 1.25, Palette.line)
        fill(context, CGRect(x: 159.65, y: 118.56, width: 5.19, height: 2.49), 1.25, Palette.line)
        context.fill(
            Path(ellipseIn: CGRect(x: 183.85, y: 118.04, width: 3.53, height: 3.53)),
            with: .color(screen == .dark ? Palette.muted : Palette.fg))
    }

    private func drawMiniAlone(in context: GraphicsContext) {
        fill(context, CGRect(x: 16, y: 104, width: 168, height: 5), 2.5, Palette.line)
        fill(context, CGRect(x: 26, y: 32, width: 148, height: 72), 19.92, Palette.faint)
        fill(context, CGRect(x: 51.62, y: 72.32, width: 14.23, height: 6.83), 3.42, Palette.line)
        fill(context, CGRect(x: 74.38, y: 72.32, width: 14.23, height: 6.83), 3.42, Palette.line)
        context.fill(
            Path(ellipseIn: CGRect(x: 140.7, y: 70.9, width: 9.68, height: 9.68)),
            with: .color(screen == .dark ? Palette.muted : Palette.fg))
    }
}

/// The lock screen on the drawn glass, in the picture's own units: a made-up wallpaper and the lock over it. Only the
/// computer's own answer opens it.
private struct LockGlass: View {
    let face: LockFace
    let glass: CGRect

    var body: some View {
        ZStack(alignment: .topLeading) {
            RoundedRectangle(cornerRadius: LaptopPicture.glassRadius, style: .continuous)
                .fill(
                    LinearGradient(
                        stops: zip(Palette.wallpaper, [0, 0.55, 1]).map { Gradient.Stop(color: $0, location: $1) },
                        startPoint: .topLeading, endPoint: .bottomTrailing)
                )
                .opacity(face.isOpen ? 1 : face.isDimmed ? 0.12 : 0.35)
                .place(glass)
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
