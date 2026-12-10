import AppKit
import LifeAppCore
import LifeAppWire
import SwiftUI

/// Step 2, him: his name, email and optional phone, read from this Mac where it can.
struct YouStep: View {
    @Bindable var setup: Setup

    var body: some View {
        SetupPage(
            setup: setup,
            answer: setup.name.trimmed.isEmpty || setup.hasInvalidPhone ? nil : "That’s me",
            act: { setup.advance() }
        ) {
            Part(at: 0) { Question("Is this you?") }
            Part(at: 1) { Lead("Read from this Mac. Life calls you by your first name.") }
            Part(at: 2) { Field(label: "Name", text: $setup.name) }
            Part(at: 3) { Field(label: "Email", text: $setup.email) }
            Part(at: 4) { Field(label: "Phone (optional, e.g. +33612345678)", text: $setup.phone) }
            if setup.hasInvalidPhone {
                Part(at: 5) {
                    Text("Use international format, like +33612345678, or leave blank.")
                        .font(Brand.sans(Brand.TextSize.line))
                        .foregroundStyle(Brand.flag)
                }
            }
            Part(at: 6) {
                PrivacyLine(
                    "Life uses your name and phone to know which messages are yours. The email is where your phone’s invite goes."
                )
            }
        }
    }
}
