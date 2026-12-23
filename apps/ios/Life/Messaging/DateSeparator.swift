import LifeUI
import SwiftUI

/// A day's name between a chat's messages, sticky at the top while its day scrolls (§10.4): plain muted words, centred in
/// their own band.
struct DateSeparator: View {
    /// "Today", "Tue 3 Dec".
    let day: String

    var body: some View {
        Text(day).font(.metaStrong).foregroundStyle(Palette.muted)
            .frame(maxWidth: .infinity)
            .padding(.top, Metrics.Spacing.m).padding(.bottom, Metrics.Spacing.xs)
            .accessibilityAddTraits(.isHeader)
    }
}
