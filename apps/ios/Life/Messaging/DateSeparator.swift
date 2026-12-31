import LifeUI
import SwiftUI

/// Where a day begins in a chat, or its messages pick up after an hour or more: "Yesterday 19:46", quiet words between the
/// messages that scroll with them and never stick (the owner, 23 Dec 2026).
struct DateSeparator: View {
    /// "Today", "Tue 3 Dec".
    let day: String
    /// "19:46".
    let time: String

    var body: some View {
        Text("\(day) \(time)").font(.meta).foregroundStyle(Palette.muted)
            .stands(as: "line: \(day) \(time)")
            .frame(maxWidth: .infinity)
            .padding(.top, Metrics.Spacing.xl).padding(.bottom, Metrics.Spacing.s)
            .accessibilityAddTraits(.isHeader)
    }
}
