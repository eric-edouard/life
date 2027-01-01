import Incidents
import LifeUI
import PendantProtocol
import SwiftUI

/// What a pendant's light means: a page of Settings, and a sheet from the Pendant screen's problems and from pairing.
struct LightGuidePage: View {
    @Environment(CaptureStore.self) private var capture

    var body: some View {
        PicturePage(title: LightGuide.title, subtitle: "What does your pendant’s light say?") {
            LightGuideStage(paired: capture.guidanceKind)
        } choices: {
            EmptyView()
        }
        .accessibilityIdentifier("pendant.lightGuide")
    }
}

struct LightGuide: View {
    static let title = "What its light means"
    @Environment(CaptureStore.self) private var capture
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        LightGuideStage(paired: capture.guidanceKind)
            .sheetScroll { SheetHeader(title: Self.title) { dismiss() } }
            .readingWidth()
            .background(Palette.sheet)
            .presentationBackground(Palette.sheet)
            .accessibilityIdentifier("pendant.lightGuide")
    }
}

/// One light as large as life, blinking as the real one does, and every other under it to pick. Kit's `PendantLight`
/// holds every word.
struct LightGuideStage: View {
    /// The paired pendant's model; nil: he picks which one he looks at.
    let paired: DeviceKind?
    @State private var picked = DeviceKind.limitless
    @State private var index = 0
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(\.dynamicTypeSize) private var size

    init(paired: DeviceKind?, picked: DeviceKind = .limitless, index: Int = 0) {
        self.paired = paired
        _picked = State(initialValue: picked)
        _index = State(initialValue: index)
    }

    var body: some View {
        let kind = paired ?? picked
        let lights = PendantLight.all(kind)
        let light = lights[min(index, lights.count - 1)]
        VStack(spacing: Metrics.Spacing.l) {
            if paired == nil {
                ChoiceSelector(
                    label: "Which pendant?", choices: DeviceKind.allCases.map { ($0, $0.pickerName) },
                    selection: picked
                ) { (picked, index) = ($0, 0) }
            }
            TimelineView(.animation(minimumInterval: 1.0 / 30, paused: reduceMotion)) { timeline in
                let time = reduceMotion ? nil : timeline.date.timeIntervalSinceReferenceDate
                VStack(spacing: Metrics.Spacing.l) {
                    lamp(light, time) { index = (index + 1) % lights.count }
                    words(light)
                    grid(lights, chosen: light, time)
                }
            }
        }
        .haptic(.selection, trigger: light.id)
    }

    private func lamp(_ light: PendantLight, _ time: TimeInterval?, next: @escaping () -> Void) -> some View {
        Button(action: next) {
            let lit = light.lit(at: time)
            PendantPicture(light: 0, led: lit.map { $0.colour.led.opacity($0.level) })
                .frame(height: Metrics.Settings.guideLamp)
                .frame(maxWidth: .infinity)
                .contentShape(.rect)
        }
        .buttonStyle(.plain)
        .accessibilityLabel("\(light.looks): \(light.means)")
        .accessibilityHint("Shows the next light")
    }

    private func words(_ light: PendantLight) -> some View {
        VStack(spacing: Metrics.Spacing.xs) {
            Text(light.means).font(.settingsFigure).foregroundStyle(Palette.fg)
            Text(light.looks).font(.line).foregroundStyle(Palette.muted)
            if let todo = light.todo {
                Text(todo).font(.titleLight).foregroundStyle(Palette.fg).padding(.top, Metrics.Spacing.xs)
            }
        }
        .multilineTextAlignment(.center)
        .fixedSize(horizontal: false, vertical: true)
        .frame(maxWidth: .infinity)
        .accessibilityElement(children: .combine)
    }

    /// Two rows of small lights, two across once the text is large.
    private func grid(_ lights: [PendantLight], chosen: PendantLight, _ time: TimeInterval?) -> some View {
        let across = size.isAccessibilitySize ? 2 : lights.count / 2
        let column = GridItem(.flexible(), spacing: Metrics.Spacing.optical, alignment: .top)
        return LazyVGrid(columns: Array(repeating: column, count: across), spacing: Metrics.Spacing.xs) {
            ForEach(Array(lights.enumerated()), id: \.element.id) { place, light in
                let isChosen = light.id == chosen.id
                Button {
                    index = place
                } label: {
                    VStack(spacing: Metrics.Spacing.s) {
                        SmallLight(light: light, time: time)
                            .frame(width: Metrics.Settings.guideLight.width, height: Metrics.Settings.guideLight.height)
                        Text(light.name).font(isChosen ? .lineStrong : .line)
                            .foregroundStyle(isChosen ? Palette.fg : Palette.muted)
                            .multilineTextAlignment(.center).minimumScaleFactor(0.8)
                    }
                    .padding(.vertical, Metrics.Spacing.s).padding(.horizontal, Metrics.Spacing.optical)
                    .frame(maxWidth: .infinity, minHeight: Metrics.Settings.guideCell, alignment: .top)
                    .background(
                        isChosen ? Palette.tint : .clear, in: .rect(cornerRadius: Metrics.Settings.guideCellRadius)
                    )
                    .contentShape(.rect)
                }
                .buttonStyle(.plain)
                .accessibilityLabel(light.looks)
                .accessibilityAddTraits(isChosen ? .isSelected : [])
            }
        }
        .accessibilityElement(children: .contain)
        .accessibilityLabel("Lights")
    }
}

/// A light small enough for the grid: it blinks as the real one, and held still each blink is one mark.
private struct SmallLight: View {
    let light: PendantLight
    /// Nil: held still.
    let time: TimeInterval?

    /// The faceplate, dark enough for a white light on a light page.
    private static let plate = Palette.token(dark: 0x2b2e34, light: 0x8d919b)

    var body: some View {
        Canvas { canvas, size in
            var canvas = canvas
            canvas.translateBy(x: size.width / 2, y: size.height / 2)
            let scale: CGFloat = size.width / 56
            canvas.scaleBy(x: scale, y: scale)
            if let time {
                Self.disc(16, Self.plate, in: canvas)
                if let lit = light.lit(at: time) { Self.disc(9, lit.colour.led.opacity(lit.level), in: canvas) }
            } else {
                drawStill(in: canvas)
            }
        }
        .accessibilityHidden(true)
    }

    private func drawStill(in canvas: GraphicsContext) {
        let first: Color = light.colours.first?.led ?? .clear
        switch light.stillMark {
        case .none: Self.disc(16, Self.plate, in: canvas)
        case .steady, .blinks(1):
            Self.disc(16, Self.plate, in: canvas)
            Self.disc(9, first, in: canvas)
        case .spark:
            Self.disc(16, Self.plate, in: canvas)
            Self.disc(4, first, in: canvas)
        case .halves:
            Self.disc(16, Self.plate, in: canvas)
            Self.half(first, isLeft: true, in: canvas)
            Self.half(light.colours[1].led, isLeft: false, in: canvas)
        case .breath:
            Self.disc(16, Self.plate, in: canvas)
            Self.disc(11, first.opacity(0.25), in: canvas)
            Self.disc(7, first.opacity(0.5), in: canvas)
            Self.disc(3.5, first, in: canvas)
        case .fast:
            for bar in 0..<9 {
                let left: CGFloat = -21 + CGFloat(bar) * 5
                canvas.block(CGRect(x: left, y: -9, width: 2.6, height: 18), radius: 1.3, first)
            }
        case .blinks(let count): Self.dots(count, first, in: canvas)
        }
    }

    /// One dot a blink, in rows of five.
    private static func dots(_ count: Int, _ color: Color, in canvas: GraphicsContext) {
        let isLong = count > 5
        let across = min(count, 5)
        let radius: CGFloat = isLong ? 3.6 : 4.4
        let step: CGFloat = isLong ? 10 : 12
        for dot in 0..<count {
            let x: CGFloat = (CGFloat(dot % across) - CGFloat(across - 1) / 2) * step
            let y: CGFloat = isLong ? (dot < 5 ? -6 : 6) : 0
            disc(radius, color, at: CGPoint(x: x, y: y), in: canvas)
        }
    }

    private static func disc(_ radius: CGFloat, _ color: Color, at middle: CGPoint = .zero, in canvas: GraphicsContext)
    {
        let box = CGRect(x: middle.x - radius, y: middle.y - radius, width: radius * 2, height: radius * 2)
        canvas.fill(Path(ellipseIn: box), with: .color(color))
    }

    private static func half(_ color: Color, isLeft: Bool, in canvas: GraphicsContext) {
        var path = Path()
        path.addArc(
            center: .zero, radius: 9, startAngle: .degrees(isLeft ? 90 : -90), endAngle: .degrees(isLeft ? 270 : 90),
            clockwise: false)
        path.closeSubpath()
        canvas.fill(path, with: .color(color))
    }
}

/// The first setup's own guide: every light of the picked model in a list.
struct LightGuideRows: View {
    let kind: DeviceKind
    var label: String?
    var surface = Surface.page
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    var body: some View {
        TimelineView(.animation(minimumInterval: 1.0 / 30, paused: reduceMotion)) { timeline in
            let time = reduceMotion ? nil : timeline.date.timeIntervalSinceReferenceDate
            let lights = PendantLight.all(kind)
            VStack(alignment: .leading, spacing: Metrics.Spacing.xl) {
                RowGroup(label: label, surface: surface) {
                    rows(lights.filter { !$0.isProblem }, time)
                }
                RowGroup(label: "When something’s wrong", surface: surface) {
                    rows(lights.filter(\.isProblem), time)
                }
            }
        }
    }

    private func rows(_ lights: [PendantLight], _ time: TimeInterval?) -> some View {
        ForEach(lights) { light in
            Row(title: light.means, detail: [light.looks, light.todo].compactMap(\.self).joined(separator: ". ")) {
                LightPicture(light: light, time: time)
            }
        }
    }
}

/// A light as a picture: its real colours, its real pattern, sunk into a faceplate. Words say the same beside it.
struct LightPicture: View {
    let light: PendantLight
    let time: TimeInterval?

    var body: some View {
        let lit = light.lit(at: time)
        ZStack {
            Circle().fill(Palette.bg)
            ZStack {
                Circle().fill(Palette.tint)
                if let lit { LightDot(color: lit.colour.led, intensity: lit.level) }
            }
            .frame(width: Metrics.Settings.lampDot, height: Metrics.Settings.lampDot)
        }
        .frame(width: Metrics.Settings.lampPlate, height: Metrics.Settings.lampPlate)
        .accessibilityHidden(true)
    }
}

private struct LightDot: View {
    let color: Color
    let intensity: Double

    var body: some View {
        Circle()
            .fill(color)
            .shadow(color: color.opacity(0.8), radius: 3)
            .shadow(color: color.opacity(0.4), radius: 7)
            .opacity(intensity)
    }
}

extension DeviceKind {
    fileprivate var pickerName: String { self == .omi ? "Omi" : "Limitless" }
}

extension PendantLight.Colour {
    /// The LED's own colour, not the app's palette (the design-system gate exempts this file for it).
    var led: Color {
        switch self {
        case .white: Color.white
        case .orange: Color(red: 1, green: 0.62, blue: 0.04)
        case .green: Color(red: 0.19, green: 0.82, blue: 0.35)
        case .blue: Color(red: 0.04, green: 0.52, blue: 1)
        case .purple: Color(red: 0.75, green: 0.35, blue: 0.95)
        case .red: Color(red: 1, green: 0.27, blue: 0.23)
        }
    }
}

/// One line on what the light says now, where it decides his next step (`PendantLight.Moment`). With no model known
/// (a first pairing from the sheet), no light advice.
struct LightHint: View {
    let moment: PendantLight.Moment
    let kind: DeviceKind?
    var alignment = TextAlignment.leading

    var body: some View {
        if let line = PendantLight.hint(moment, kind: kind) {
            Text(line).font(.line).foregroundStyle(Palette.muted).multilineTextAlignment(alignment)
                .fixedSize(horizontal: false, vertical: true)
                .accessibilityIdentifier("pendant.lightHint")
        }
    }
}

#if DEBUG
    private struct LightGuideSample: View {
        var paired: DeviceKind?
        var index = 0

        var body: some View {
            ScrollView { LightGuideStage(paired: paired, index: index).padding(Metrics.gutter) }
                .background(Palette.bg)
        }
    }

    #Preview("Light guide: which one isn’t known") { LightGuideSample() }
    #Preview("Light guide: Limitless, storage full, dark") {
        LightGuideSample(paired: .limitless, index: 5).preferredColorScheme(.dark)
    }
    #Preview("Light guide: Omi") { LightGuideSample(paired: .omi, index: 1) }
    #Preview("Light guide: Omi off, dark") {
        LightGuideSample(paired: .omi, index: 5).preferredColorScheme(.dark)
    }
    #Preview("Light guide: held still") {
        HStack {
            ForEach(PendantLight.all(.limitless).prefix(6)) { light in
                SmallLight(light: light, time: nil)
                    .frame(width: Metrics.Settings.guideLight.width, height: Metrics.Settings.guideLight.height)
            }
        }
        .padding(Metrics.gutter)
    }
    #Preview("Light guide: largest text") {
        LightGuideSample(paired: .limitless).dynamicTypeSize(.accessibility5)
    }
#endif
