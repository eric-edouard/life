import LifeWire
import LifeUI
import SwiftUI
import UIKit

/// A day's pill between a chat's messages, sticky at the top while its day scrolls (§10.4): on glass, centred in its
/// own band, so what scrolls under it never shares its row.
struct DateSeparator: View {
    /// "Today", "Tue 3 Dec".
    let day: String

    var body: some View {
        Text(day).font(.metaStrong).foregroundStyle(Palette.fg)
            .padding(.horizontal, Metrics.Spacing.m).padding(.vertical, Metrics.Spacing.xs)
            .glassEffect(.overContent, in: .capsule)
            .frame(maxWidth: .infinity)
            .padding(.top, Metrics.Spacing.s).padding(.bottom, Metrics.Spacing.xs)
            .accessibilityAddTraits(.isHeader)
    }
}
