import LifeUI
import LifeWire
import SwiftUI

/// What only this person's page could show: one picture, what they are like with him, and their years. A part that isn't
/// there leaves no room.
struct PersonPortrait: View {
    let portrait: PersonNow.Portrait
    let person: PersonNow
    /// The room between its sections, the page's own.
    let sectionRoom: CGFloat

    var body: some View {
        VStack(alignment: .leading, spacing: sectionRoom) {
            if let picture = portrait.picture, let visual = picture.visual {
                VStack(alignment: .leading, spacing: Metrics.Spacing.l) {
                    VStack(alignment: .leading, spacing: Metrics.Spacing.xs) {
                        Text(picture.title).font(.header).foregroundStyle(Palette.fg).accessibilityAddTraits(.isHeader)
                        Text(picture.caption).font(.line).foregroundStyle(Palette.muted)
                    }
                    RichVisualView(visual: visual)
                }
            }
            if let about = portrait.about { AboutThem(about: about) }
            if !portrait.years.isEmpty { YourYears(years: portrait.years, person: person) }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }
}

/// How they are with him: two or three things, then their own words, larger.
private struct AboutThem: View {
    let about: PersonNow.Portrait.About

    var body: some View {
        VStack(alignment: .leading, spacing: Metrics.Spacing.l) {
            Text(about.title).font(.header).foregroundStyle(Palette.fg).accessibilityAddTraits(.isHeader)
            ForEach(Array(about.lines.enumerated()), id: \.offset) { _, line in
                RowWords(title: line.title, text: line.text).accessibilityElement(children: .combine)
            }
            if let quote = about.quote {
                VStack(alignment: .leading, spacing: Metrics.Spacing.xs) {
                    Text(verbatim: "“\(quote.text)”").font(.clipTranscript).foregroundStyle(Palette.fg)
                    Text(verbatim: quote.source()).font(.line).foregroundStyle(Palette.muted)
                }
                .padding(.top, Metrics.Spacing.s)
                .accessibilityElement(children: .combine)
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }
}

/// Each year with the days they were in touch, newest first. A tap opens what happened that year.
private struct YourYears: View {
    let years: [PersonNow.Portrait.Year]
    let person: PersonNow
    @State private var open: Set<Int> = []
    @Environment(\.dynamicTypeSize) private var size

    var body: some View {
        VStack(alignment: .leading, spacing: Metrics.Spacing.s) {
            Text("Your years").font(.header).foregroundStyle(Palette.fg).accessibilityAddTraits(.isHeader)
            ForEach(years, id: \.from) { row($0) }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .motion(Motion.standard, value: open)
    }

    private func row(_ year: PersonNow.Portrait.Year) -> some View {
        let isOpen = open.contains(year.from)
        let days = person.daysInTouch(in: year)
        // At the accessibility sizes the days sit under their year.
        let layout =
            size.isAccessibilitySize
            ? AnyLayout(VStackLayout(alignment: .leading, spacing: Metrics.Spacing.xs))
            : AnyLayout(HStackLayout(alignment: .firstTextBaseline, spacing: Metrics.Spacing.l))
        return Button {
            open.formSymmetricDifference([year.from])
        } label: {
            VStack(alignment: .leading, spacing: Metrics.Spacing.xs) {
                layout {
                    Text(verbatim: year.label).font(.rowTitle).foregroundStyle(Palette.fg)
                    if !size.isAccessibilitySize { Spacer(minLength: Metrics.Spacing.zero) }
                    if let days { Text(verbatim: days).font(.line).monospacedDigit().foregroundStyle(Palette.muted) }
                }
                if isOpen {
                    Text(verbatim: year.text).font(.line).foregroundStyle(Palette.muted)
                        .multilineTextAlignment(.leading).transition(Motion.fadeInOnly)
                }
            }
            .frame(maxWidth: .infinity, minHeight: Metrics.tapTarget, alignment: .leading)
            .contentShape(.rect)
        }
        .buttonStyle(.plain)
        .accessibilityLabel([year.label, days, isOpen ? year.text : nil].compactMap(\.self).joined(separator: ". "))
        .accessibilityHint(isOpen ? "Hides what happened" : "Shows what happened")
    }
}
