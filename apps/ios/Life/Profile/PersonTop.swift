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
                    DayNumeral(day: top.lately[n].date, showsMonth: top.spansMonths)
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
                _ = withAnimation(Motion.standard) { uncovered.insert(day) }
            } label: {
                // One line, its tap reaching into the room between the rows.
                Text(PersonNow.Top.RecentDay.cover).font(.line).foregroundStyle(Palette.muted)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .contentShape(.rect.inset(by: -Metrics.Spacing.content))
            }
            .buttonStyle(.plain)
            .accessibilityLabel(day.spoken(isCovered: true))
        } else {
            RowWords(title: day.title, text: day.text)
                .accessibilityElement(children: .ignore)
                .accessibilityLabel(day.spoken(isCovered: false))
        }
    }
}

/// A bold title and a muted line under it.
struct RowWords: View {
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

/// A day's number, large and quiet (or prominent for an active request), with its short month underneath.
/// A hidden "00" fixes its minimum width so every dated section shares one left edge.
struct DayNumeral: View {
    let day: PersonNow.Top.Day
    var showsMonth = true
    var isProminent = false

    var body: some View {
        VStack(alignment: .leading, spacing: Metrics.Spacing.zero) {
            ZStack(alignment: .leading) {
                Text("00").font(.profileName).monospacedDigit().hidden()
                Text(day.number()).font(.profileName).monospacedDigit()
            }
            if showsMonth { Text(day.month()).font(.meta) }
        }
        .foregroundStyle(isProminent ? Palette.fg : Palette.muted)
    }
}

/// Rows in two columns: a narrow label, as wide as the widest, and its words. When `hasLabels` is false, there is no
/// empty left column. At accessibility sizes the label sits above them. VoiceOver skips the label: the words say it.
struct LabelledRows<Label: View, Words: View>: View {
    let count: Int
    var hasLabels = true
    var alignment: Alignment = .leadingFirstTextBaseline
    @ViewBuilder let label: (Int) -> Label
    @ViewBuilder let words: (Int) -> Words
    @Environment(\.dynamicTypeSize) private var size

    var body: some View {
        if !hasLabels {
            VStack(alignment: .leading, spacing: Metrics.Spacing.l) {
                ForEach(0..<count, id: \.self) { n in
                    words(n)
                }
            }
        } else if size.isAccessibilitySize {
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
                alignment: alignment, horizontalSpacing: Metrics.Spacing.l,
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
