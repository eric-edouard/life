import LifeUI
import SwiftUI

extension View {
    /// On iPhone and iPhone Duo, Settings pages keep today's exact `readingWidth()` layout.
    func settingsPageColumn(wide _: Bool) -> some View {
        readingWidth()
    }
}

/// On iPhone and iPhone Duo, two-column desktop pairs stack in a single `VStack` so outer modifiers (such as bottom
/// padding) apply once to the pair, matching the pre-seam layout verbatim.
func settingsColumns<First: View, Second: View>(
    firstGap: CGFloat = Metrics.Spacing.l,
    @ViewBuilder first: () -> First,
    @ViewBuilder second: () -> Second
) -> some View {
    SettingsPhoneColumns(firstGap: firstGap, first: first(), second: second())
}

private struct SettingsPhoneColumns<First: View, Second: View>: View {
    let firstGap: CGFloat
    let first: First
    let second: Second

    var body: some View {
        VStack(alignment: .leading, spacing: Metrics.Spacing.zero) {
            Group(subviews: first) { views in
                if !views.isEmpty {
                    VStack(alignment: .leading, spacing: Metrics.Spacing.zero) { views }
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .padding(.bottom, firstGap)
                }
            }
            second
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }
}
