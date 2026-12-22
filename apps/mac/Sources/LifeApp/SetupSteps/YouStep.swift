import AppKit
import LifeAppCore
import SwiftUI

/// Step 3, identity & always-on choice: confirm name (optional email/phone behind disclosure), disclosed default-ON
/// always-on power switch, and inline Login Item approval only when macOS requires it.
struct YouStep: View {
    @Bindable var setup: Setup
    @State private var showContactDetails = false

    private var detailsExpanded: Bool {
        showContactDetails
            || !setup.email.trimmed.isEmpty
            || !setup.phone.trimmed.isEmpty
            || setup.hasInvalidPhone
    }

    private var alwaysOnExplanation: String {
        setup.keepsAwake
            ? "Life keeps working with the lid closed. The screen can turn off. Your Mac sleeps at 10% battery or if it gets too hot. After you choose an AI, macOS asks for your password once."
            : "Your Mac can sleep as usual. Life pauses while it sleeps."
    }

    var body: some View {
        SetupPage(
            setup: setup,
            answer: "That’s me",
            isAnswerOn: setup.canConfirmYou,
            act: { setup.confirmYou() }
        ) {
            Part(at: 0) { Question("Is this you?") }
            Part(at: 1) { Lead("We found this name on your Mac. Life calls you by your first name.") }
            Part(at: 2) { Field(label: "Name", text: $setup.name) }
            Part(at: 3) {
                VStack(alignment: .leading, spacing: Brand.Spacing.row) {
                    if let suggested = setup.suggestedEmail, setup.email.trimmed.isEmpty {
                        HStack(spacing: Brand.Spacing.s) {
                            Chip(words: "Use \(suggested)", small: true) {
                                setup.acceptSuggestedEmail()
                                showContactDetails = true
                            }
                        }
                    }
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
                            Field(label: "Email (optional)", text: $setup.email)
                            Field(label: "Phone (optional)", text: $setup.phone, placeholder: "+33612345678")
                            if setup.hasInvalidPhone {
                                HStack(spacing: Brand.Spacing.row) {
                                    Text("Use international format, like +33612345678, or leave blank.")
                                        .font(Brand.sans(Brand.TextSize.line))
                                        .foregroundStyle(Brand.flag)
                                        .fixedSize(horizontal: false, vertical: true)
                                    QuietChip(words: "Clear phone") { setup.clearPhone() }
                                }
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
                    Text(alwaysOnExplanation)
                        .font(Brand.sans(Brand.TextSize.line))
                        .lineSpacing(Brand.Spacing.optical)
                        .foregroundStyle(Brand.muted)
                        .fixedSize(horizontal: false, vertical: true)
                }
            }
            if setup.supervisor.loginItemNeedsApproval {
                Part(at: 5) {
                    Tile {
                        Text("Open Life when you log in so it starts after a restart.")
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
