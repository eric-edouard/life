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

/// How long an AI keeps what it gets.
struct DataKept: View {
    let words: String

    var body: some View {
        VStack(alignment: .leading, spacing: Metrics.Spacing.xs) {
            Text("Data kept").font(.line).foregroundStyle(Palette.muted)
            Text(words).font(.profileName).foregroundStyle(Palette.fg).fixedSize(horizontal: false, vertical: true)
        }
        .padding(.vertical, Metrics.Spacing.m)
        .accessibilityElement(children: .combine)
    }
}
