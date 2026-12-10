import LifeNavigation
import LifeWire
import LifeUI
import SwiftUI

struct ProfileRows: View {
    let profile: ProfileSummary
    @Binding var path: [SettingsPath]

    var body: some View {
        VStack(spacing: Metrics.Spacing.zero) {
            let parts = ProfilePart.allCases
            ForEach(Array(parts.enumerated()), id: \.element) { index, part in
                NavigationLink(value: SettingsPath.profile(part)) {
                    Row(title: part.title, detail: part.summary(profile), isInList: true) { RowValue() }
                }
                .buttonStyle(.groupedRow())
            }
        }
        .padding(.horizontal, -Metrics.gutter)
    }
}
