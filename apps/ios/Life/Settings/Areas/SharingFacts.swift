import LifeNavigation
import LifeUI
import SwiftUI

/// What someone receives, one tick each.
struct ReceivedList: View {
    let items: [String]

    var body: some View {
        VStack(alignment: .leading, spacing: Metrics.Spacing.m) {
            ForEach(items, id: \.self) { item in
                HStack(alignment: .firstTextBaseline, spacing: Metrics.Spacing.m) {
                    Glyph(.tick, size: 18).foregroundStyle(Palette.muted)
                        .alignmentGuide(.firstTextBaseline) { $0[.bottom] - Metrics.Spacing.xs }
                    Text(item).font(.titleLight).foregroundStyle(Palette.fg)
                        .fixedSize(horizontal: false, vertical: true)
                }
                .accessibilityElement(children: .combine)
            }
        }
        .padding(.vertical, Metrics.Spacing.s)
    }
}

/// What someone never receives, under a lock.
struct NotShared: View {
    let what: String

    var body: some View {
        SettingsGroupTitle(title: "Not shared")
        HStack(alignment: .firstTextBaseline, spacing: Metrics.Spacing.m) {
            Image(systemName: "lock").font(.titleLight).foregroundStyle(Palette.muted).accessibilityHidden(true)
            Text(what).font(.titleLight).foregroundStyle(Palette.fg).fixedSize(horizontal: false, vertical: true)
        }
        .padding(.vertical, Metrics.Spacing.s)
    }
}

/// Made-up words of the kind someone receives, always captioned "Example".
struct SharedExample: View {
    let quotes: [String]

    var body: some View {
        ExampleFigure(caption: "Example", spoken: quotes.joined(separator: ". ")) {
            VStack(alignment: .leading, spacing: Metrics.Spacing.s) {
                ForEach(quotes, id: \.self) { Text("“\($0)”").font(.rowTitle).foregroundStyle(Palette.fg) }
            }
        }
        .padding(.vertical, Metrics.Spacing.m)
    }

    static let memory = ["Dinner with Nadia on Friday", "Rent is due"]
    static let agents = ["When is my train?", "Find a dentist"]
}

/// How long an AI keeps what it gets, and its price.
struct AITermsFacts: View {
    let terms: AITerms
    var showsPrice = true
    @Environment(\.dynamicTypeSize) private var size

    var body: some View {
        let layout =
            size.isAccessibilitySize
            ? AnyLayout(VStackLayout(alignment: .leading, spacing: Metrics.Spacing.m))
            : AnyLayout(HStackLayout(alignment: .top, spacing: Metrics.Spacing.l))
        layout {
            fact("Data kept", terms.kept)
            if showsPrice { fact("Price", terms.price) }
        }
        .padding(.vertical, Metrics.Spacing.m)
    }

    private func fact(_ title: String, _ value: String) -> some View {
        VStack(alignment: .leading, spacing: Metrics.Spacing.xs) {
            Text(title).font(.line).foregroundStyle(Palette.muted)
            Text(value).font(.profileName).foregroundStyle(Palette.fg).fixedSize(horizontal: false, vertical: true)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .accessibilityElement(children: .combine)
    }
}

/// Made-up words on their way to an AI.
struct AIFlowExample: View {
    let quotes: [String]
    let name: String
    let color: Color

    var body: some View {
        ExampleFigure(caption: "Example", spoken: "\(quotes.joined(separator: ", ")), sent to \(name)") {
            HStack(spacing: Metrics.Spacing.m) {
                VStack(alignment: .leading, spacing: Metrics.Spacing.s) {
                    ForEach(quotes, id: \.self) { Text("“\($0)”").font(.rowTitle).foregroundStyle(Palette.fg) }
                }
                .frame(maxWidth: .infinity, alignment: .leading)
                Canvas { context, size in
                    var line = Path()
                    line.move(to: CGPoint(x: 2, y: size.height / 2))
                    line.addLine(to: CGPoint(x: size.width - 2, y: size.height / 2))
                    context.stroke(
                        line, with: .color(color), style: StrokeStyle(lineWidth: 4, lineCap: .round, dash: [8, 9]))
                }
                .frame(maxWidth: .infinity, maxHeight: Metrics.Settings.linkHeight)
                VStack(spacing: Metrics.Spacing.s) {
                    Text(name.prefix(1).uppercased()).font(.settingsFigure).foregroundStyle(Palette.on)
                        .frame(width: Metrics.Settings.exampleDisc, height: Metrics.Settings.exampleDisc)
                        .background(color, in: .circle)
                    Text(name).font(.bodyStrong).foregroundStyle(Palette.fg).multilineTextAlignment(.center)
                        .lineLimit(2)
                }
                .frame(maxWidth: .infinity)
            }
        }
        .padding(.vertical, Metrics.Spacing.l)
    }
}
