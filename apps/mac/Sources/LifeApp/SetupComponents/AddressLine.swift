import LifeAppCore
import SwiftUI

/// The address on one line: `https://` small and muted, the name large, the domain muted beside it.
struct AddressLine<Name: View>: View {
    let suffix: String
    @ViewBuilder let name: Name

    var body: some View {
        HStack(alignment: .firstTextBaseline, spacing: Brand.Spacing.s0) {
            Text("https://").font(Brand.sans(Brand.TextSize.body, Brand.Weight.s500)).foregroundStyle(Brand.muted)
                .padding(
                    .trailing, Brand.Spacing.s2)
            name.font(Brand.sans(Brand.TextSize.onboardingTitle, Brand.Weight.s600))
            Text(suffix).font(Brand.sans(Brand.TextSize.onboardingTitle, Brand.Weight.s500)).foregroundStyle(
                Brand.muted)
        }
        .tracking(Brand.Size.sminus0_3)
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
