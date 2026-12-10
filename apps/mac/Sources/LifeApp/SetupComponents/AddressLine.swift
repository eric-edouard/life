import LifeAppCore
import SwiftUI

/// The address on one line: `https://` small and muted, the name large, the domain muted beside it.
struct AddressLine<Name: View>: View {
    let suffix: String
    @ViewBuilder let name: Name

    var body: some View {
        HStack(alignment: .firstTextBaseline, spacing: Brand.Spacing.none) {
            Text("https://").font(Brand.sans(Brand.TextSize.body, Brand.Weight.medium)).foregroundStyle(Brand.muted)
                .padding(
                    .trailing, Brand.Spacing.optical)
            name.font(Brand.sans(Brand.TextSize.onboardingTitle, Brand.Weight.semibold))
            Text(suffix).font(Brand.sans(Brand.TextSize.onboardingTitle, Brand.Weight.medium)).foregroundStyle(
                Brand.muted)
        }
        .tracking(Brand.Size.addressTracking)
        .lineLimit(1)
        .minimumScaleFactor(Brand.minimumAddressScale)
    }
}

extension AddressLine where Name == Text {
    /// A whole address the helper gave: its name drawn large between the scheme and the domain it already says.
    init(address: String, suffix: String) {
        let host = URL(string: address)?.host() ?? address
        self.init(suffix: suffix) { Text(host.components(separatedBy: ".").first ?? host) }
    }
}
