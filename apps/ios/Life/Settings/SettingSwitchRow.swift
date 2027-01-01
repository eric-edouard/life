import LifeWire
import LifeUI
import SwiftUI

/// A switch row: the title and its switch, and why Life refused his newest change of it, under them.
struct SettingSwitchRow: View {
    let title: String
    /// What it does, under its name.
    var detail: String?
    let isOn: Bool
    var isTicked: Bool?
    /// "Not saved: …", while his newest change shows refused.
    var refusal: String?
    var set: (Bool) -> Void = { _ in }
    @Environment(\.dynamicTypeSize) private var textSize

    var body: some View {
        VStack(alignment: .leading, spacing: Metrics.Spacing.zero) {
            HStack(spacing: Metrics.Spacing.m) {
                VStack(alignment: .leading, spacing: Metrics.Spacing.optical) {
                    SettingTitle(title: title, value: isOn, confirmed: isTicked)
                    if let detail {
                        Text(detail).font(.line).foregroundStyle(Palette.muted)
                            .fixedSize(horizontal: false, vertical: true)
                    }
                }
                RowSwitch(title: title, isOn: isOn, set: set)
            }
            .padding(.vertical, textSize.isAccessibilitySize ? Metrics.Spacing.m : Metrics.Spacing.zero)
            .frame(minHeight: Metrics.tapTarget + Metrics.Spacing.s)
            if let refusal { TapLine(state: .refused(refusal)).padding(.bottom, Metrics.Spacing.m) }
        }
    }
}
