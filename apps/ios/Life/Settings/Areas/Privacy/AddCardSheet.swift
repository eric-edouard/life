import LifeUI
import MacLink
import SwiftUI

/// A payment card typed once, or brought from his password app. AutoFill fills it (`textContentType`). It goes to this
/// device's Keychain and nowhere else, and the sheet forgets it as it leaves.
struct AddCardSheet: View {
    let savedCards: SavedCards
    let now: () -> Date
    let onSaved: () -> Void
    let close: () -> Void
    @Environment(OutsideThreadDoor.self) private var door
    @Environment(\.scenePhase) private var scenePhase
    @State private var number = ""
    @State private var holder = ""
    @State private var expiry = ""
    @State private var code = ""
    @State private var problem: String?
    @State private var isPasscodeMissing = false

    var body: some View {
        VStack(alignment: .leading, spacing: Metrics.Spacing.s) {
            Text("Saved here unless you choose to sync. You approve each use.")
                .font(.onboardingLead).foregroundStyle(Palette.muted)
                .fixedSize(horizontal: false, vertical: true)
                .padding(.bottom, Metrics.Spacing.s)
            SignInField(prompt: "Card number", text: $number, content: .creditCardNumber)
            SignInField(prompt: "Name on the card", text: $holder, content: .creditCardName)
            HStack(spacing: Metrics.Spacing.s) {
                SignInField(prompt: "Expires MM/YY", text: $expiry, content: .creditCardExpiration)
                SignInField(prompt: "Security code", text: $code, content: .creditCardSecurityCode, isSecret: true)
            }
            if let problem = problem ?? (isPasscodeMissing ? DestinationCopy.setPasscode : nil) {
                Text(problem).font(.line).foregroundStyle(Palette.flag)
                    .fixedSize(horizontal: false, vertical: true)
                    .accessibilityIdentifier("vault.card.problem")
            }
            Button("Save card", action: save)
                .buttonStyle(.pill(.filled))
                .frame(maxWidth: .infinity)
                .disabled(number.isEmpty || expiry.isEmpty)
                .padding(.top, Metrics.Spacing.s)
                .accessibilityIdentifier("vault.card.save")
            Button("Bring it from your password app") {
                close()
                door.open(.vault(.loginSources), zoom: .system)
            }
            .buttonStyle(.pill(.quiet))
            .frame(maxWidth: .infinity)
        }
        // Out of the app switcher, and of the picture iOS keeps for it.
        .privacySensitive()
        .opacity(scenePhase == .active ? 1 : 0)
        // Back with a passcode set, the line goes; only his next tap saves.
        .onChange(of: scenePhase) {
            if scenePhase == .active, isPasscodeMissing { isPasscodeMissing = !SavedLogins.deviceHasPasscode() }
        }
        .onChange(of: expiry) { expiry = PaymentCard.Expiry.whileTyping(expiry) }
        .onChange(of: [number, holder, expiry, code]) { problem = nil }
        .onDisappear { (number, holder, expiry, code) = ("", "", "", "") }
        .sheetScroll { SheetHeader(title: "Add a card", close: close) }
        .fittedSheet()
    }

    private func save() {
        guard let month = PaymentCard.Expiry(typed: expiry) else {
            problem = "Check the expiry date. It looks like 08/29."
            return
        }
        guard let card = PaymentCard(number: number, holder: holder, expiry: month, code: code, now: now()) else {
            problem = "Check the card number, the expiry date and the security code."
            return
        }
        Task { await store(card) }
    }

    private func store(_ card: PaymentCard) async {
        let outcome = await savedCards.add([card])
        if outcome.saved == 1 {
            onSaved()
            close()
        } else if outcome.skipped == 1 {
            problem = "This card is already in your Vault."
        } else {
            isPasscodeMissing = outcome.refusal == .noPasscode
            // His own Cancel says nothing.
            problem = outcome.refusal == nil ? "The card wasn’t saved. Try again." : nil
        }
    }
}

extension PaymentCard.Face {
    var name: String { "\(brand) ending \(lastFour)" }
    /// "Expires 08/29", as the card itself says it.
    var expires: String { "Expires \(expiry.typed)" }
}

extension SavedCard {
    var displayName: String { face.name + (position > 1 ? ", card \(position)" : "") }
}
