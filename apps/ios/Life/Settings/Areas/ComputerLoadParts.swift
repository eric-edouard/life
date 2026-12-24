import LifeUI
import LifeWire
import SwiftUI

/// His computer's processor, memory and disk, drawn as the parts themselves and filling as they are used
/// (`docs/design/2026-12-24-computer-load`). Orange/red memory and disk offer Ask Life actions beside their status.
struct ComputerLoadParts: View {
    /// Nil until Life has said.
    let load: ComputerLoad?
    var ask: (String) -> Void = { _ in }
    @Environment(\.dynamicTypeSize) private var size

    var body: some View {
        let layout =
            size.isAccessibilitySize
            ? AnyLayout(VStackLayout(spacing: Metrics.Spacing.l))
            : AnyLayout(HStackLayout(alignment: .top, spacing: Metrics.Spacing.s))
        GlassEffectContainer {
            layout {
                ForEach(ComputerLoad.Kind.allCases, id: \.self) { kind in part(kind, load?[kind]) }
            }
        }
        .motion(Motion.standard, value: load)
    }

    private func part(_ kind: ComputerLoad.Kind, _ part: ComputerLoad.Part?) -> some View {
        let alarm: Color? =
            switch part?.level {
            case .orange: Palette.warn
            case .red: Palette.critical
            case .fine, .unknown, nil: nil
            }
        let actions = kind.askActions(for: part)
        return VStack(spacing: Metrics.Spacing.xs) {
            VStack(spacing: Metrics.Spacing.xs) {
                ComputerPartDrawing(
                    kind: kind, used: Double(part?.percent ?? 0) / 100, fill: alarm ?? Palette.fg
                )
                .frame(height: Metrics.Settings.loadPart)
                .padding(.bottom, Metrics.Spacing.s)
                // The line stays without a reading, so the three names stay level.
                Text(part.map { "\($0.percent)%" } ?? " ").font(.settingsFigure).monospacedDigit()
                    .foregroundStyle(alarm ?? Palette.fg)
                Text(kind.name).font(.bodyStrong).foregroundStyle(Palette.fg)
            }
            .accessibilityElement(children: .ignore)
            .accessibilityLabel(kind.spoken(part))
            HStack(alignment: .center, spacing: Metrics.Spacing.xs) {
                Text(kind.words(part)).font(.line).foregroundStyle(alarm ?? Palette.muted)
                    .fixedSize(horizontal: false, vertical: true)
                    .accessibilityHidden(true)
                if !actions.isEmpty {
                    Menu {
                        ForEach(actions) { action in
                            Button(action.title) { ask(action.prompt) }
                        }
                    } label: {
                        Glyph(.sparkle, size: Metrics.Spacing.l)
                            .foregroundStyle(alarm ?? Palette.fg)
                            .frame(width: Metrics.chip, height: Metrics.chip)
                            .glassEffect(.control.interactive(), in: .circle)
                            .frame(width: Metrics.tapTarget, height: Metrics.tapTarget)
                            .contentShape(.circle)
                            .padding(-(Metrics.tapTarget - Metrics.chip) / 2)
                    }
                    .menuOrder(.fixed)
                    .accessibilityLabel("Ask Life about \(kind.name.lowercased())")
                    .accessibilityIdentifier("settings.computer.load.\(kind.rawValue).ask")
                }
            }
        }
        .multilineTextAlignment(.center)
        .frame(maxWidth: .infinity)
    }
}

/// A chip, two memory sticks' worth of modules, or a drive's slabs, on the design's own grid, 72 high.
private struct ComputerPartDrawing: View, Animatable {
    let kind: ComputerLoad.Kind
    /// 0 to 1; how much of it is filled.
    var used: Double
    let fill: Color

    var animatableData: Double {
        get { used }
        set { used = newValue }
    }

    var body: some View {
        Canvas { context, size in
            let scale = size.height / 72
            context.translateBy(x: (size.width - width * scale) / 2, y: 0)
            context.scaleBy(x: scale, y: scale)
            switch kind {
            case .cpu: chip(context)
            case .memory: memory(context)
            case .disk: disk(context)
            }
        }
        .accessibilityHidden(true)
    }

    private var width: CGFloat {
        switch kind {
        case .cpu: 88
        case .memory: 96
        case .disk: 76
        }
    }

    private func block(_ context: GraphicsContext, _ rect: CGRect, _ radius: CGFloat, _ color: Color) {
        context.fill(Path(roundedRect: rect, cornerRadius: radius), with: .color(color))
    }

    /// 16 cells, filled whole from the bottom row.
    private func chip(_ context: GraphicsContext) {
        for index in 0..<4 {
            let step = CGFloat(index) * 13.2
            for pin in [
                CGRect(x: 21 + step, y: 0, width: 5, height: 9), CGRect(x: 21 + step, y: 63, width: 5, height: 9),
            ]
                + [CGRect(x: 8, y: 13 + step, width: 9, height: 5), CGRect(x: 71, y: 13 + step, width: 9, height: 5)]
            {
                block(context, pin, 2, Palette.frame)
            }
        }
        block(context, CGRect(x: 14, y: 6, width: 60, height: 60), 11, Palette.frame)
        let lit = Int((used * 16).rounded())
        for cell in 0..<16 {
            let rect = CGRect(
                x: 20.5 + CGFloat(cell % 4) * 12.2, y: 49.1 - CGFloat(cell / 4) * 12.2, width: 10.4, height: 10.4)
            block(context, rect, 3, cell < lit ? fill : Palette.line)
        }
    }

    /// How much of one slot is filled, 0 to 1; a sliver under a tenth would read as a stray mark.
    private func filled(_ share: Double) -> Double { share < 0.1 ? 0 : min(share, 1) }

    /// Four modules on their board, each filled from its foot, left first.
    private func memory(_ context: GraphicsContext) {
        var board = Path()
        board.move(to: CGPoint(x: 8, y: 14))
        board.addLine(to: CGPoint(x: 88, y: 14))
        board.addQuadCurve(to: CGPoint(x: 94, y: 20), control: CGPoint(x: 94, y: 14))
        board.addLine(to: CGPoint(x: 94, y: 50))
        board.addQuadCurve(to: CGPoint(x: 90, y: 54), control: CGPoint(x: 94, y: 54))
        for point in [(54.0, 54.0), (54, 49), (46, 49), (46, 54), (6, 54)] {
            board.addLine(to: CGPoint(x: point.0, y: point.1))
        }
        board.addQuadCurve(to: CGPoint(x: 2, y: 50), control: CGPoint(x: 2, y: 54))
        board.addLine(to: CGPoint(x: 2, y: 20))
        board.addQuadCurve(to: CGPoint(x: 8, y: 14), control: CGPoint(x: 2, y: 14))
        context.fill(board, with: .color(Palette.frame))
        for module in 0..<4 {
            let slot = CGRect(x: 9 + CGFloat(module) * 20.3, y: 21, width: 16.5, height: 24)
            block(context, slot, 3.5, Palette.line)
            let height = slot.height * filled(used * 4 - Double(module))
            var clipped = context
            clipped.clip(to: Path(roundedRect: slot, cornerRadius: 3.5))
            clipped.fill(
                Path(CGRect(x: slot.minX, y: slot.maxY - height, width: slot.width, height: height)), with: .color(fill)
            )
        }
        for foot in [7, 16.6, 26.2, 35.8, 55, 64.6, 74.2, 83.8] {
            block(context, CGRect(x: foot, y: 54, width: 5, height: 7), 1.5, Palette.frame)
        }
    }

    /// Five slabs, filled from the bottom one, each from its left.
    private func disk(_ context: GraphicsContext) {
        block(context, CGRect(x: 8, y: 1, width: 60, height: 70), 12, Palette.frame)
        for slab in 0..<5 {
            let rect = CGRect(x: 15, y: 55.5 - CGFloat(slab) * 11.9, width: 46, height: 8.6)
            block(context, rect, 3, Palette.line)
            let width = rect.width * filled(used * 5 - Double(slab))
            if width > 0 {
                block(context, CGRect(x: rect.minX, y: rect.minY, width: width, height: rect.height), 3, fill)
            }
        }
    }
}

#if DEBUG
    private func loadSample(_ load: ComputerLoad?, note: String? = nil) -> some View {
        ScrollView {
            VStack(spacing: Metrics.Spacing.xl) {
                ComputerLoadParts(load: load)
                if let note { SettingsNoteLine(text: note) }
            }
            .padding(Metrics.gutter)
        }
        .background(Palette.bg)
    }

    private let calmLoad = ComputerLoad(
        cpu: .init(level: .fine, percent: 24), memory: .init(level: .fine, percent: 52),
        disk: .init(level: .fine, percent: 61, freeGb: 390))

    #Preview("Load: calm") { loadSample(calmLoad) }
    #Preview("Load: orange, dark") {
        loadSample(
            .init(
                cpu: .init(level: .orange, percent: 91), memory: .init(level: .orange, percent: 86),
                disk: .init(level: .orange, percent: 92, freeGb: 80))
        ).preferredColorScheme(.dark)
    }
    #Preview("Load: red") {
        loadSample(
            .init(
                cpu: .init(level: .red, percent: 98), memory: .init(level: .red, percent: 97),
                disk: .init(level: .red, percent: 97, freeGb: 28)))
    }
    #Preview("Load: unknown") { loadSample(ComputerLoad(memory: calmLoad.memory)) }
    #Preview("Load: last known") { loadSample(calmLoad, note: "Last known, from before the connection was lost.") }
    #Preview("Load: largest text") { loadSample(calmLoad).dynamicTypeSize(.accessibility5) }
#endif
