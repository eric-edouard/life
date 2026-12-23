import LifeUI
import LifeWire
import SwiftUI

/// Where things stand with someone: the headline, a sentence or two, then what is coming, to do or open.
struct WhereThingsStand: View {
    let top: PersonNow.Top

    var body: some View {
        VStack(alignment: .leading, spacing: Metrics.Spacing.l) {
            VStack(alignment: .leading, spacing: Metrics.Spacing.s) {
                Text(top.headline).font(.header).foregroundStyle(Palette.fg).accessibilityAddTraits(.isHeader)
                Text(top.text).font(.body15).foregroundStyle(Palette.fg)
            }
            if !top.rows.isEmpty {
                LabelledRows(count: top.rows.count) { n in
                    Text(top.rows[n].label()).font(.line).foregroundStyle(Palette.muted)
                } words: { n in
                    RowWords(title: top.rows[n].title, text: top.rows[n].text)
                        .accessibilityElement(children: .ignore)
                        .accessibilityLabel(top.rows[n].spoken())
                }
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }
}

/// The last days with someone: each day's number, large and quiet, beside what happened. A private day's words are
/// covered until he taps them, and again at the next opening.
struct RecentDays: View {
    let top: PersonNow.Top
    /// The private days he uncovered. Kept by their words, so a day rewritten meanwhile is covered again.
    @State private var uncovered: Set<PersonNow.Top.RecentDay> = []

    var body: some View {
        if !top.lately.isEmpty {
            VStack(alignment: .leading, spacing: Metrics.Spacing.l) {
                Text("Lately").font(.header).foregroundStyle(Palette.fg).accessibilityAddTraits(.isHeader)
                LabelledRows(count: top.lately.count) { n in
                    VStack(alignment: .leading, spacing: Metrics.Spacing.zero) {
                        Text(top.lately[n].date.number()).font(.profileName)
                        if top.spansMonths { Text(top.lately[n].date.month()).font(.meta) }
                    }
                    .foregroundStyle(Palette.muted)
                } words: { n in
                    words(top.lately[n])
                }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
        }
    }

    @ViewBuilder private func words(_ day: PersonNow.Top.RecentDay) -> some View {
        let isCovered = day.isPrivate && !uncovered.contains(day)
        if isCovered {
            Button {
                uncovered.insert(day)
            } label: {
                coverable(day, isCovered: true)
            }
            .buttonStyle(.plain)
            .accessibilityLabel(day.spoken(isCovered: true))
        } else {
            coverable(day, isCovered: false)
                .accessibilityElement(children: .ignore)
                .accessibilityLabel(day.spoken(isCovered: false))
        }
    }

    /// A private day takes the same room covered or not, so nothing moves when he taps.
    private func coverable(_ day: PersonNow.Top.RecentDay, isCovered: Bool) -> some View {
        ZStack(alignment: .leadingFirstTextBaseline) {
            RowWords(title: day.title, text: day.text).opacity(isCovered ? 0 : 1)
            if day.isPrivate {
                Text(PersonNow.Top.RecentDay.cover).font(.line).foregroundStyle(Palette.muted)
                    .opacity(isCovered ? 1 : 0)
            }
        }
        .frame(minHeight: day.isPrivate ? Metrics.tapTarget : nil, alignment: .topLeading)
        .contentShape(.rect)
    }
}

/// A bold title and a muted line under it.
private struct RowWords: View {
    let title: String
    let text: String

    var body: some View {
        VStack(alignment: .leading, spacing: Metrics.Spacing.xs) {
            Text(title).font(.rowTitle).foregroundStyle(Palette.fg)
            if !text.isEmpty { Text(text).font(.line).foregroundStyle(Palette.muted) }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }
}

/// Rows in two columns: a narrow label, as wide as the widest, and its words. At the accessibility sizes the label sits
/// above them. VoiceOver skips the label: the words say it.
private struct LabelledRows<Label: View, Words: View>: View {
    let count: Int
    @ViewBuilder let label: (Int) -> Label
    @ViewBuilder let words: (Int) -> Words
    @Environment(\.dynamicTypeSize) private var size

    var body: some View {
        if size.isAccessibilitySize {
            VStack(alignment: .leading, spacing: Metrics.Spacing.l) {
                ForEach(0..<count, id: \.self) { n in
                    VStack(alignment: .leading, spacing: Metrics.Spacing.xs) {
                        label(n).accessibilityHidden(true)
                        words(n)
                    }
                }
            }
        } else {
            Grid(
                alignment: .leadingFirstTextBaseline, horizontalSpacing: Metrics.Spacing.l,
                verticalSpacing: Metrics.Spacing.l
            ) {
                ForEach(0..<count, id: \.self) { n in
                    GridRow {
                        label(n).fixedSize().accessibilityHidden(true)
                        words(n)
                    }
                }
            }
        }
    }
}
