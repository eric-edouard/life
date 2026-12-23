import LifeNavigation
import LifeWire
import LifeUI
import SwiftUI

/// Profile's editors, each pushing its page, from his directory as `read_settings` gives it.
struct ProfileRows: View {
    let profile: ProfileSummary
    @Binding var path: [SettingsPath]

    var body: some View {
        VStack(spacing: Metrics.Spacing.zero) {
            let parts = ProfilePart.allCases
            ForEach(Array(parts.enumerated()), id: \.element) { index, part in
                SettingsLink(value: SettingsPath.profile(part)) {
                    Row(title: part.title, detail: part.summary(profile), isInList: true) { RowValue() }
                }
                .buttonStyle(.groupedRow())
            }
        }
        .padding(.horizontal, -Metrics.gutter)
    }
}
