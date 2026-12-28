import AppKit
import LifeAppCore
import SwiftUI

/// Identity confirmation inside the AI step, after any macOS restart.
struct IdentityFields: View {
    @Bindable var setup: Setup
    @State private var showContactDetails = false

    private var detailsExpanded: Bool {
        showContactDetails
            || !setup.email.trimmed.isEmpty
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
        }
    }
}
