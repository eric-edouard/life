import AppKit
import LifeAppCore
import SwiftUI

/// Step 3, identity & always-on choice: confirm name (optional email/phone behind disclosure), disclosed default-ON
/// always-on power switch, and inline Login Item approval only when macOS requires it.
struct YouStep: View {
    @Bindable var setup: Setup
    @State private var showContactDetails = false

    private var detailsExpanded: Bool {
        showContactDetails || setup.hasInvalidPhone
    }

    var body: some View {
        SetupPage(
            setup: setup,
            answer: setup.youAnswer,
            act: { setup.advance() }
        ) {
            Part(at: 0) { Question("Is this you?") }
            Part(at: 1) { Lead("We found this name on your Mac. Life calls you by your first name.") }
            Part(at: 2) { Field(label: "Name", text: $setup.name) }
            Part(at: 3) {
                VStack(alignment: .leading, spacing: Brand.Spacing.row) {
                    Button {
                        showContactDetails.toggle()
                    } label: {
                        HStack(spacing: Brand.Spacing.xs) {
                            Image(systemName: detailsExpanded ? "chevron.down" : "chevron.right")
                                .font(Brand.sans(Brand.FontSize.caption, Brand.Weight.semibold))
                                .accessibilityHidden(true)
                            Text("Add email or phone (optional)")
                                .font(Brand.sans(Brand.TextSize.line, Brand.Weight.medium))
                        }
                        .foregroundStyle(Brand.muted)
                    }
                    .buttonStyle(.plain)

                    if detailsExpanded {
                        VStack(alignment: .leading, spacing: Brand.Spacing.row) {
                            Field(label: "Email", text: $setup.email)
                            Field(label: "Phone", text: $setup.phone, placeholder: "+33612345678")
                            if setup.hasInvalidPhone {
                                Text("Use international format, like +33612345678, or leave blank.")
                                    .font(Brand.sans(Brand.TextSize.line))
                                    .foregroundStyle(Brand.flag)
                            }
                            PrivacyLine(
                                "Life uses your name, email and phone to know which messages and mail are yours."
                            )
                        }
                    }
                }
            }
            Part(at: 4) {
                Tile {
                    Toggle("Keep this Mac always on", isOn: $setup.keepsAwake)
                        .toggleStyle(AlwaysOnSwitchStyle())
                        .font(Brand.sans(Brand.TextSize.line, Brand.Weight.semibold))
                    Text(
                        "The screen still turns off. Your Mac stays awake with the lid closed, and sleeps at 10% battery or if it gets too hot. macOS will ask for your password once after you pick an AI."
                    )
                    .font(Brand.sans(Brand.FontSize.small))
                    .lineSpacing(Brand.Spacing.optical)
                    .foregroundStyle(Brand.muted)
                    .fixedSize(horizontal: false, vertical: true)
                }
            }
            if setup.supervisor.loginItemNeedsApproval {
                Part(at: 5) {
                    Tile {
                        Text("Allow Life to open at login so it stays running after a restart.")
                            .font(Brand.sans(Brand.TextSize.line))
                            .foregroundStyle(Brand.flag)
                            .fixedSize(horizontal: false, vertical: true)
                        Chip(words: "Open Login Items") { setup.supervisor.onOpenLoginItems?() }
                    }
                }
            }
        }
    }
}

/// Brand-tinted switch so the enabled track stays unmistakably sage in dark setup windows (including inactive ones).
private struct AlwaysOnSwitchStyle: ToggleStyle {
    func makeBody(configuration: Configuration) -> some View {
        Button {
            configuration.isOn.toggle()
        } label: {
            HStack(alignment: .center, spacing: Brand.Spacing.row) {
                configuration.label
                    .foregroundStyle(Brand.fg)
                Spacer(minLength: Brand.Spacing.row)
                Capsule()
                    .fill(configuration.isOn ? Brand.ok : Brand.glass)
                    .frame(width: Brand.Size.languagePill, height: Brand.Size.stepRow)
                    .overlay(alignment: configuration.isOn ? .trailing : .leading) {
                        Circle()
                            .fill(Brand.fg)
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
