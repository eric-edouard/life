import LifeNavigation
import LifeUI
import SwiftUI

/// What Life reads flowing into his computer, and what flows out of it: the thicker the line, the more it carries.
struct DataSharingMap: View {
    let sources: [DataSource]
    let recipients: [DataRecipient]
    let openSources: () -> Void
    let open: (DataRecipient) -> Void
    @Environment(\.dynamicTypeSize) private var size

    /// Icons in one row, and recipients side by side before their names no longer fit.
    private static let iconsAcross = 8
    private static let discsAcross = 5

    var body: some View {
        VStack(spacing: Metrics.Spacing.zero) {
            if !sources.isEmpty { inflow }
            LaptopPicture(screen: .memory).frame(width: Metrics.Settings.mapLaptop)
            Text("Memory stored here").font(.lineStrong).foregroundStyle(Palette.fg)
                .padding(.top, Metrics.Spacing.s)
            if size > .large || recipients.count > Self.discsAcross { list } else { discs }
        }
        .frame(maxWidth: .infinity)
    }

    private var inflow: some View {
        let rows = (sources.count + Self.iconsAcross - 1) / Self.iconsAcross
        let columns = (sources.count + rows - 1) / rows
        return Button(action: openSources) {
            VStack(spacing: Metrics.Spacing.zero) {
                LazyVGrid(
                    columns: Array(repeating: GridItem(.flexible(), spacing: Metrics.Spacing.zero), count: columns),
                    spacing: Metrics.Spacing.s
                ) {
                    ForEach(sources) { SourceIcon(source: $0, size: Metrics.Settings.mapIcon) }
                }
                Color.clear.frame(height: Metrics.Settings.mapInflow)
            }
            // Each line starts under its own icon, passing behind the rows below it.
            .background {
                Canvas { context, size in
                    let foot = size.height - Metrics.Settings.mapInflow
                    for (index, source) in sources.enumerated() {
                        let x = size.width / Double(columns) * (Double(index % columns) + 0.5)
                        let row = Double(index / columns)
                        var line = Path()
                        line.move(
                            to: CGPoint(
                                x: x, y: row * (Metrics.Settings.mapIcon + Metrics.Spacing.s) + Metrics.Settings.mapIcon
                            ))
                        line.addLine(to: CGPoint(x: x, y: foot))
                        line.addPath(
                            Self.curve(from: CGPoint(x: x, y: foot), to: CGPoint(x: size.width / 2, y: size.height)))
                        context.stroke(
                            line, with: .color(SourceIcon.color(source).opacity(source.isHidden ? 0.25 : 0.7)),
                            lineWidth: 2.5)
                    }
                }
            }
            .contentShape(.rect)
        }
        .buttonStyle(SpringPressStyle(pressedScale: 0.98))
        .accessibilityElement(children: .ignore)
        .accessibilityLabel("Data sources: \(sources.map(\.name).formatted(.list(type: .and)))")
        .accessibilityAddTraits(.isButton)
        .accessibilityAction(.default, openSources)
    }

    private var discs: some View {
        VStack(spacing: Metrics.Spacing.zero) {
            Canvas { context, size in
                for (index, recipient) in recipients.enumerated() {
                    let to = size.width / Double(recipients.count) * (Double(index) + 0.5)
                    context.stroke(
                        Self.curve(from: CGPoint(x: size.width / 2, y: 0), to: CGPoint(x: to, y: size.height)),
                        with: .color(recipient.color),
                        style: StrokeStyle(lineWidth: recipient.flow, lineCap: .round))
                }
            }
            .frame(height: Metrics.Settings.mapOutflow)
            .accessibilityHidden(true)
            HStack(alignment: .top, spacing: Metrics.Spacing.zero) {
                ForEach(recipients) { recipient in
                    Button {
                        open(recipient)
                    } label: {
                        VStack(spacing: Metrics.Spacing.xs) {
                            RecipientDisc(recipient: recipient, size: Metrics.Settings.mapDisc)
                            // A line a word at most, so a long one shrinks a little rather than break in two.
                            Text(recipient.name).font(.heading).foregroundStyle(Palette.fg)
                                .lineLimit(recipient.name.split(separator: " ").count).minimumScaleFactor(0.75)
                            Text(recipient.gets).font(.meta).foregroundStyle(Palette.muted)
                        }
                        .multilineTextAlignment(.center)
                        .padding(.horizontal, Metrics.Spacing.optical)
                        .frame(maxWidth: .infinity)
                        .contentShape(.rect)
                    }
                    .buttonStyle(SpringPressStyle(pressedScale: 0.96))
                }
            }
        }
    }

    /// The same recipients as rows, when their names no longer fit under the lines.
    private var list: some View {
        VStack(spacing: Metrics.Spacing.zero) {
            ForEach(recipients) { recipient in
                HStack(spacing: Metrics.Spacing.m) {
                    RecipientDisc(recipient: recipient, size: Metrics.tapTarget)
                    SettingsRowButton(title: recipient.name, detail: recipient.gets) { open(recipient) }
                }
            }
        }
        .padding(.top, Metrics.Spacing.l)
    }

    private static func curve(from: CGPoint, to: CGPoint) -> Path {
        var path = Path()
        path.move(to: from)
        let middle = (from.y + to.y) / 2
        path.addCurve(to: to, control1: CGPoint(x: from.x, y: middle), control2: CGPoint(x: to.x, y: middle))
        return path
    }
}

extension DataRecipient {
    /// Memory's lines are `fg`, his agents' `ai`, anything smaller quiet.
    var color: Color { buildsMemory ? Palette.fg : runsAgents ? Palette.ai : Palette.frame }
    /// On its grey, only full ink reads.
    fileprivate var isQuiet: Bool { !buildsMemory && !runsAgents }

    /// How wide its line is drawn: what it gets, by eye, never a measure.
    fileprivate var flow: CGFloat {
        switch kind {
        case .ai: buildsMemory ? (runsAgents ? 12 : 10) : 7
        case .someAgents: 4
        case .microsoft: 3
        case .apple, .developer: 2
        }
    }
}

/// A recipient's first letter in its colour; Life's own mark for its developer.
struct RecipientDisc: View {
    let recipient: DataRecipient
    let size: CGFloat

    var body: some View {
        Group {
            if recipient.kind == .developer {
                Glyph(.life, size: size * 0.5)
            } else {
                Text(recipient.name.prefix(1).uppercased()).font(.rowTitle)
            }
        }
        .foregroundStyle(recipient.isQuiet ? Palette.fg : Palette.on)
        .frame(width: size, height: size)
        .background(recipient.color, in: .circle)
        .accessibilityHidden(true)
    }
}
