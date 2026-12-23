import LifeUI
import LifeWire
import SwiftUI

/// Drawings of setup's day, on a fixed box: made-up, and never a control.
private struct Drawing: View {
    let box: CGSize
    let label: String
    let draw: (inout GraphicsContext) -> Void

    var body: some View {
        Canvas { context, size in
            context.scaleBy(x: size.width / box.width, y: size.height / box.height)
            draw(&context)
        }
        .aspectRatio(box, contentMode: .fit)
        .accessibilityElement()
        .accessibilityLabel(label)
        .accessibilityAddTraits(.isImage)
    }
}

/// The computer working through the night, its memory as lit dots, under a few stars and the moon.
struct NightPicture: View {
    let isAwake: Bool

    var body: some View {
        ZStack {
            Drawing(box: CGSize(width: 353, height: 290), label: "Your computer at night, working") { context in
                for star in 0..<26 {
                    let at = CGPoint(x: Double((star * 97 + 31) % 353), y: Double((star * 53 + 17) % 170))
                    let radius: Double = [1.2, 1.8, 1][star % 3]
                    context.fill(
                        Path(ellipseIn: CGRect(x: at.x, y: at.y, width: radius * 2, height: radius * 2)),
                        with: .color(Palette.fg.opacity([0.5, 0.25, 0.75][star % 3])))
                }
                context.fill(Moon().path(in: CGRect(x: 262, y: 24, width: 48, height: 48)), with: .color(Palette.fg))
            }
            LaptopPicture(screen: isAwake ? .memory : .dark)
                .frame(maxWidth: Metrics.Settings.finishLaptop)
                .padding(.top, Metrics.Spacing.xxl * 2)
        }
        .motion(Motion.onboardingStep, value: isAwake)
    }
}

/// Ten years, a dot for each week: those Life reads are lit, the newest first.
struct PastPicture: View {
    /// How many weeks back Life reads.
    let weeks: Int
    private static let all = 520
    private static let columns = 26

    var body: some View {
        // Each dot lights after the one before it, so a longer choice is seen reaching further back.
        PhasedDots(lit: Double(min(weeks, Self.all)), all: Self.all, columns: Self.columns)
            .motion(Motion.fills, value: weeks)
            .aspectRatio(CGSize(width: 353, height: 262), contentMode: .fit)
            .accessibilityElement()
            .accessibilityLabel("Weeks of your past, one dot each")
            .accessibilityAddTraits(.isImage)
    }
}

private struct PhasedDots: View, Animatable {
    var lit: Double
    let all: Int
    let columns: Int

    nonisolated var animatableData: Double {
        get { lit }
        set { lit = newValue }
    }

    var body: some View {
        Canvas { context, size in
            let step = CGSize(width: size.width / Double(columns), height: size.height / Double(all / columns))
            let radius = min(step.width, step.height) * 0.32
            for week in 0..<all {
                let place = all - 1 - week
                let center = CGPoint(
                    x: (Double(place % columns) + 0.5) * step.width, y: (Double(place / columns) + 0.5) * step.height)
                let strength = 0.13 + 0.87 * min(max(lit - Double(week), 0), 1)
                context.fill(
                    Path(
                        ellipseIn: CGRect(
                            x: center.x - radius, y: center.y - radius, width: radius * 2, height: radius * 2)),
                    with: .color(Palette.fg.opacity(strength)))
            }
        }
    }
}

/// A made-up night: how long, and its stages.
struct SleepPicture: View {
    private static let stages = [2, 1, 3, 3, 2, 1, 0, 1, 3, 2, 2, 1, 0, 2, 1, 1, 0, 2]

    var body: some View {
        VStack(alignment: .leading, spacing: Metrics.Spacing.s) {
            Text(verbatim: "7 h 12").font(.settingsFigure).foregroundStyle(Palette.fg)
            Drawing(box: CGSize(width: 340, height: 166), label: "A night of sleep, 7 hours 12") { context in
                for (index, stage) in Self.stages.enumerated() {
                    let bar = CGRect(
                        x: Double(index) * 18.8, y: [0, 44, 88, 132][stage], width: index % 3 == 1 ? 18.8 : 15,
                        height: 34)
                    context.fill(
                        Path(roundedRect: bar, cornerRadius: 8, style: .continuous),
                        with: .color(Palette.fg.opacity([0.25, 0.45, 0.7, 1][stage])))
                }
            }
            HStack {
                Text(verbatim: "23:48")
                Spacer()
                Text(verbatim: "07:16")
            }
            .font(.line).monospacedDigit().foregroundStyle(Palette.muted)
        }
        .dynamicTypeSize(.large)
        .accessibilityElement(children: .combine)
    }
}

/// A made-up map with one conversation's place on it. The pin lands a moment after the map.
struct MapPicture: View {
    let isOn: Bool
    @Environment(\.dayPresence) private var presence
    @State private var hasLanded = false

    var body: some View {
        Drawing(box: CGSize(width: 353, height: 270), label: "Conversations on a map") { context in
            func road(_ width: Double, _ points: [CGPoint]) {
                var path = Path()
                path.move(to: points[0])
                path.addCurve(to: points[3], control1: points[1], control2: points[2])
                context.stroke(
                    path, with: .color(Palette.line), style: .init(lineWidth: width, lineCap: .round))
            }
            road(17, [.init(x: -10, y: 196), .init(x: 120, y: 160), .init(x: 220, y: 230), .init(x: 370, y: 74)])
            road(10, [.init(x: 60, y: -10), .init(x: 80, y: 80), .init(x: 60, y: 160), .init(x: 122, y: 280)])
            road(10, [.init(x: 236, y: -10), .init(x: 226, y: 90), .init(x: 264, y: 170), .init(x: 246, y: 280)])
            road(10, [.init(x: -10, y: 70), .init(x: 110, y: 50), .init(x: 220, y: 110), .init(x: 370, y: 176)])
        }
        .overlay {
            VStack(spacing: Metrics.Spacing.xs) {
                VStack(spacing: Metrics.Spacing.optical) {
                    Text("Coffee with Sam").font(.bodyStrong).foregroundStyle(Palette.fg)
                    Text("Tuesday, 10:20").font(.line).foregroundStyle(Palette.muted)
                }
                .padding(.horizontal, Metrics.Spacing.l).padding(.vertical, Metrics.Spacing.s)
                .background(Palette.raised, in: .rect(cornerRadius: Metrics.Settings.bannerRadius))
                Glyph(.pin, size: Metrics.Chat.rowFace).foregroundStyle(Palette.fg)
            }
            .opacity(isOn && hasLanded ? 1 : 0)
            .offset(y: hasLanded ? 0 : -Metrics.Spacing.xxl)
            .dynamicTypeSize(.large)
        }
        .onChange(of: presence.isShown, initial: true) { _, isShown in
            if isShown {
                Motion.animate(Motion.pillApproved.delay(0.42)) { hasLanded = true }
            } else {
                hasLanded = false
            }
        }
        .motion(Motion.onboardingStep, value: isOn)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel("Conversations on a map")
    }
}

/// A mail that became a meeting, on a made-up morning.
struct MailPicture: View {
    let isOn: Bool

    var body: some View {
        VStack(alignment: .leading, spacing: Metrics.Spacing.l) {
            HStack(spacing: Metrics.Spacing.s) {
                Spacer()
                ProductTile(product: KnownProduct(id: "gmail"), name: "Gmail", size: Metrics.tapTarget)
                ProductTile(product: KnownProduct(id: "calendar"), name: "Google Calendar", size: Metrics.tapTarget)
            }
            meeting("Market stall, Sam", detail: nil, isNew: false)
            meeting("Call the printer", detail: "from their mail this morning", isNew: true)
                .opacity(isOn ? 1 : Metrics.Opacity.dim)
        }
        .padding(.horizontal, Metrics.Spacing.m)
        .motion(Motion.onboardingStep, value: isOn)
        .dynamicTypeSize(.large)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel("A mail turned into a meeting")
    }

    private func meeting(_ title: String, detail: String?, isNew: Bool) -> some View {
        HStack(alignment: .top, spacing: Metrics.Spacing.m) {
            Text(verbatim: isNew ? "11:00" : "09:00").font(.line).monospacedDigit().foregroundStyle(Palette.muted)
            VStack(alignment: .leading, spacing: Metrics.Spacing.optical) {
                Text(title).font(.rowTitle).foregroundStyle(isNew ? Palette.on : Palette.fg)
                if let detail { Text(detail).font(.line).foregroundStyle(Palette.on.opacity(Metrics.Opacity.notSent)) }
            }
            .padding(Metrics.Spacing.m)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(isNew ? Palette.fg : Palette.tile, in: .rect(cornerRadius: Metrics.Radius.block))
        }
    }
}

/// A question asked, and Life's answer once an AI answers.
struct AnswerPicture: View {
    let isAnswered: Bool

    var body: some View {
        VStack(alignment: .leading, spacing: Metrics.Spacing.l) {
            Text("When does Mum’s train arrive?").font(.onboardingLead).foregroundStyle(Palette.fg)
                .padding(.horizontal, Metrics.Spacing.l).padding(.vertical, Metrics.Spacing.m)
                .background(Palette.tint, in: .rect(cornerRadius: Metrics.Radius.block))
                .frame(maxWidth: .infinity, alignment: .trailing)
            if isAnswered {
                VStack(alignment: .leading, spacing: Metrics.Spacing.xs) {
                    Text("18:42, platform 4.").font(.settingsFigure).foregroundStyle(Palette.fg)
                    Text("She wrote it on Tuesday. Leave by 18:15.").font(.onboardingLead).foregroundStyle(Palette.fg)
                }
                .appears(Motion.words)
            } else {
                HStack(spacing: Metrics.Spacing.s) {
                    ForEach(0..<3, id: \.self) { _ in
                        Circle().fill(Palette.fg).frame(width: Metrics.flagDot, height: Metrics.flagDot)
                    }
                }
                .opacity(Metrics.Opacity.dim)
                .frame(minHeight: Metrics.Chat.rowFace)
            }
        }
        .motion(Motion.onboardingStep, value: isAnswered)
        .dynamicTypeSize(.large)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(isAnswered ? "A question, answered" : "A question, waiting for an answer")
    }
}

/// Life's page in iPhone Settings, with the one thing to change in it.
struct PhoneSettingsPicture: View {
    let before: String
    let change: String
    let after: String
    /// A tick to choose, rather than a switch to turn on.
    var isChoice = false
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    var body: some View {
        VStack(spacing: Metrics.Spacing.zero) {
            other(before)
            PhaseAnimator(reduceMotion ? [true] : [false, true]) { isOn in
                HStack {
                    Text(change).font(.rowTitle).foregroundStyle(Palette.fg)
                    Spacer()
                    if isChoice {
                        Glyph(.tick, size: Metrics.Spacing.l).foregroundStyle(Palette.ai).opacity(isOn ? 1 : 0)
                    } else {
                        Capsule().fill(isOn ? Palette.ok : Palette.frame)
                            .frame(width: Metrics.tapTarget + Metrics.Spacing.m, height: Metrics.Settings.waitingIcon * 0.7)
                            .overlay(alignment: isOn ? .trailing : .leading) {
                                Capsule().fill(Color.white).padding(Metrics.Spacing.optical)
                                    .aspectRatio(1.5, contentMode: .fit)
                            }
                    }
                }
                .frame(minHeight: Metrics.tapTarget)
            } animation: { isOn in
                isOn ? Motion.onboardingStep.delay(0.9) : Motion.onboardingStep.delay(1.6)
            }
            other(after)
        }
        .padding(.horizontal, Metrics.Spacing.l).padding(.vertical, Metrics.Spacing.xs)
        .frame(maxWidth: Metrics.Day.settingsRows)
        .background(Palette.tile, in: .rect(cornerRadius: Metrics.Settings.tileRadius))
        .dynamicTypeSize(.large)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel("Life’s page in iPhone Settings, with \(change)")
    }

    private func other(_ name: String) -> some View {
        Text(name).font(.titleLight).foregroundStyle(Palette.fg)
            .frame(maxWidth: .infinity, minHeight: Metrics.tapTarget, alignment: .leading)
            .opacity(Metrics.Opacity.dim)
    }
}

/// The apps people write in, joined to the computer that reads them.
struct ChatsPicture: View {
    let apps: [Integration]

    var body: some View {
        VStack(spacing: Metrics.Spacing.l) {
            HStack(spacing: Metrics.Spacing.m) {
                ForEach(apps.prefix(5), id: \.id) { app in
                    ProductTile(
                        product: app.network.flatMap { KnownProduct(id: $0) }, name: app.name,
                        size: Metrics.Settings.rowTile, isOn: app.setup == .connected)
                }
            }
            LaptopPicture().frame(maxWidth: Metrics.Settings.finishLaptop)
        }
        .accessibilityElement(children: .ignore)
        .accessibilityLabel("Your chats, going to your computer")
    }
}

/// A voice's rays: loose until it is known.
struct KnownVoicePicture: View {
    let isKnown: Bool
    private static let rays = 24

    var body: some View {
        ZStack {
            ForEach(0..<Self.rays, id: \.self) { ray in
                Capsule().fill(Palette.fg.opacity(isKnown || ray % 3 == 0 ? 1 : Metrics.Opacity.earlier))
                    .frame(
                        width: Metrics.Spacing.s * 0.75,
                        height: Metrics.Spacing.xl * [1, 0.7, 1.3, 0.85][ray % 4] * (isKnown ? 1.2 : 0.7)
                    )
                    .offset(y: -Metrics.Day.ray)
                    .rotationEffect(.degrees(Double(ray) * 360 / Double(Self.rays)))
                    .motion(Motion.onboardingStep.delay(Double(ray) * 0.014), value: isKnown)
            }
            Glyph(isKnown ? .tick : .mic, size: Metrics.Chat.rowFace)
                .foregroundStyle(isKnown ? Palette.ok : Palette.fg)
        }
        .frame(width: Metrics.Day.picture, height: Metrics.Day.picture)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(isKnown ? "Your voice, known" : "Your voice, not known yet")
    }
}

/// The computer and this iPhone, and what passes between them.
struct LinkPicture: View {
    enum State { case going, together, apart }

    let state: State
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    var body: some View {
        HStack(alignment: .bottom, spacing: Metrics.Spacing.m) {
            LaptopPicture(screen: state == .apart ? .dark : .life).frame(maxWidth: Metrics.Day.lead / 2)
            dots
            RoundedRectangle(cornerRadius: Metrics.Spacing.l, style: .continuous).fill(Palette.frame)
                .overlay {
                    RoundedRectangle(cornerRadius: Metrics.Spacing.m, style: .continuous).fill(Palette.paper)
                        .overlay {
                            Glyph(.life, size: Metrics.Spacing.xl).foregroundStyle(Palette.fg)
                        }
                        .padding(Metrics.Spacing.xs)
                }
                .frame(width: Metrics.Chat.rowFace, height: Metrics.Chat.rowFace * 2)
        }
        .motion(Motion.onboardingStep, value: state)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(
            state == .together
                ? "Your computer and this iPhone, connected"
                : state == .going ? "Your computer and this iPhone, connecting" : "Your computer, not answering")
    }

    private var dots: some View {
        PhaseAnimator(state == .going && !reduceMotion ? [0, 1, 2] : [state == .together ? 3 : 4]) { lit in
            HStack(spacing: Metrics.Spacing.s) {
                ForEach(0..<3, id: \.self) { dot in
                    Circle().fill(state == .together ? Palette.ok : Palette.fg)
                        .opacity(lit == dot || lit == 3 ? 1 : Metrics.Opacity.wash)
                        .frame(width: Metrics.flagDot, height: Metrics.flagDot)
                }
            }
        } animation: { _ in Motion.standard }
        .frame(height: Metrics.Chat.rowFace * 2)
    }
}

/// The day to come: Life in the middle, what it will do around it, from the moon on.
struct DayIntroPicture: View {
    private static let marks: [Glyph.Mark] = [.moon, .heart, .pin, .pendant, .chat, .bubble]
    @Environment(\.dayPresence) private var presence

    var body: some View {
        GeometryReader { space in
            let radius = space.size.width * 0.425
            let center = CGPoint(x: space.size.width / 2, y: space.size.height - Metrics.Spacing.l)
            DayRing(radius: radius).stroke(
                Palette.tint, style: .init(lineWidth: Metrics.Day.track, lineCap: .round))
            Glyph(.life, size: space.size.width * 0.24).foregroundStyle(Palette.fg)
                .position(x: center.x, y: center.y - Metrics.Chat.rowFace)
            ForEach(Array(Self.marks.enumerated()), id: \.offset) { index, mark in
                let angle = Double.pi * (1 - (Double(index) + 0.32) / 5.64)
                Glyph(mark, size: Metrics.Spacing.xl).foregroundStyle(Palette.fg)
                    .frame(width: Metrics.Chat.rowFace, height: Metrics.Chat.rowFace)
                    .background(Palette.tile, in: .circle)
                    .background { Circle().fill(Palette.bg).padding(-Metrics.Spacing.xs) }
                    .stageElement(isPresented: presence.isShown, order: index * 2 + 1, direction: presence.direction)
                    .position(x: center.x + radius * cos(angle), y: center.y - radius * sin(angle))
            }
        }
        .aspectRatio(CGSize(width: 353, height: 250), contentMode: .fit)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel("Your day, from the night to the evening")
    }
}

nonisolated private struct DayRing: Shape {
    let radius: CGFloat

    func path(in rect: CGRect) -> Path {
        Path { path in
            path.addArc(
                center: CGPoint(x: rect.midX, y: rect.maxY - 16), radius: radius, startAngle: .degrees(180),
                endAngle: .degrees(360), clockwise: false)
        }
    }
}
