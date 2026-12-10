import SwiftUI

/// A group's heading (the design's `h3.grp`): what it gathers, with a word on why in the same quiet type.
struct GroupHeading: View {
    let words: String
    var note: String?

    var body: some View {
        HStack(alignment: .firstTextBaseline, spacing: Brand.Spacing.compact) {
            Text(words).font(Brand.sans(Brand.TextSize.heading, Brand.Weight.bold))
            if let note { Text(note).font(Brand.sans(Brand.TextSize.heading)) }
        }
        .foregroundStyle(Brand.muted)
        .padding(.top, Brand.Spacing.s)
        .padding(.bottom, Brand.Spacing.headingLift)
    }
}
