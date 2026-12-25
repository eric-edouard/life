import SwiftUI

/// Life's switch: brand-tinted, so the enabled track stays unmistakably sage in dark windows (including inactive ones).
struct LifeSwitchStyle: ToggleStyle {
    /// Its words stand beside it already: only VoiceOver says them again.
    var hidesLabel = false
    @Environment(\.colorScheme) private var colorScheme

    func makeBody(configuration: Configuration) -> some View {
        Button {
            configuration.isOn.toggle()
        } label: {
            HStack(alignment: .center, spacing: Brand.Spacing.row) {
                if !hidesLabel {
                    configuration.label
                        .foregroundStyle(Brand.fg)
                    Spacer(minLength: Brand.Spacing.row)
                }
                Capsule()
                    .fill(configuration.isOn ? Brand.ok : Brand.glass)
                    .frame(width: Brand.Size.languagePill, height: Brand.Size.stepRow)
                    .overlay(alignment: configuration.isOn ? .trailing : .leading) {
                        // The knob is light on both themes, as macOS draws its own.
                        Circle()
                            .fill(colorScheme == .dark ? Brand.fg : Brand.paper)
                            .frame(width: Brand.Spacing.l, height: Brand.Spacing.l)
                            .padding(Brand.Spacing.tight)
                    }
                    .animation(Brand.Motion.rowHover, value: configuration.isOn)
            }
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityValue(configuration.isOn ? "On" : "Off")
        .accessibilityAddTraits(.isToggle)
    }
}
