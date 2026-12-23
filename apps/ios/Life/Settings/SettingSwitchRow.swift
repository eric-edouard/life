import LifeWire
import LifeUI
import SwiftUI

/// A switch row: the title and its switch, and why Life refused his newest change of it, under them.
struct SettingSwitchRow: View {
    let title: String
    let isOn: Bool
    var isTicked: Bool?
    /// "Not saved: …", while his newest change shows refused.
    var refusal: String?
    var set: (Bool) -> Void = { _ in }

    var body: some View {
        VStack(alignment: .leading, spacing: Metrics.Spacing.zero) {
            HStack(spacing: Metrics.Spacing.m) {
                SettingTitle(title: title, value: isOn, confirmed: isTicked)
                RowSwitch(title: title, isOn: isOn, set: set)
            }
            .frame(minHeight: Metrics.tapTarget + Metrics.Spacing.s)
            if let refusal { TapLine(state: .refused(refusal)).padding(.bottom, Metrics.Spacing.m) }
        }
    }
}
