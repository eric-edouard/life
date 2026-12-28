import AppKit
import LifeAppCore
import SwiftUI

/// Identity confirmation inside the AI step, after any macOS restart.
struct IdentityFields: View {
    @Bindable var setup: Setup
    @State private var showPhone = false

    private var phoneExpanded: Bool {
        showPhone
            || !setup.phone.trimmed.isEmpty
            || setup.hasInvalidPhone
    }

    var body: some View {
        Group {
            Part(at: 0) { Question("Is this you?") }
            Part(at: 1) { Lead("We found this name on your Mac. Life calls you by your first name.") }
            Part(at: 2) { Field(label: "Name", text: $setup.name) }
            Part(at: 3) {
                VStack(alignment: .leading, spacing: Brand.Spacing.row) {
                    if let suggested = setup.suggestedEmail, setup.email.trimmed.isEmpty {
                        HStack(spacing: Brand.Spacing.s) {
                            Chip(words: "Use \(suggested)", small: true) {
                                setup.acceptSuggestedEmail()
                            }
                        }
                    }
                    Field(label: "Email (optional)", text: $setup.email)
                    Button {
                        showPhone.toggle()
                    } label: {
                        HStack(spacing: Brand.Spacing.xs) {
                            Image(systemName: phoneExpanded ? "chevron.down" : "chevron.right")
                                .font(Brand.sans(Brand.FontSize.caption, Brand.Weight.semibold))
                                .accessibilityHidden(true)
                            Text("Add phone number (optional)")
                                .font(Brand.sans(Brand.TextSize.line, Brand.Weight.medium))
                        }
                        .foregroundStyle(Brand.muted)
                    }
                    .buttonStyle(.plain)

                    if phoneExpanded {
                        VStack(alignment: .leading, spacing: Brand.Spacing.row) {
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
                        }
                    }

                    PrivacyLine(
                        phoneExpanded
                            ? "Life uses your name, email and phone to know which messages and mail are yours."
                            : "Your email helps Life recognize which messages and mail are yours."
                    )
                }
            }
        }
    }
}
