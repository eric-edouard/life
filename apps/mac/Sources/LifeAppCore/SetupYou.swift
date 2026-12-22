import Foundation

extension Setup {
    public var canConfirmYou: Bool { !name.trimmed.isEmpty && !hasInvalidPhone }

    public var youAnswer: String? { canConfirmYou ? "That’s me" : nil }

    public var currentIdentityDraft: ConfirmedIdentity {
        ConfirmedIdentity(
            name: name.trimmed,
            email: email.trimmed,
            phone: PhoneNumber.cleaned(phone),
            keepsAwake: keepsAwake
        )
    }

    public var hasMatchingIdentityConfirmation: Bool {
        guard let confirmed = confirmedIdentity else { return false }
        return confirmed == currentIdentityDraft
    }

    /// Explicitly accepts the Mac's discovered iCloud address into the visible Email field.
    public func acceptSuggestedEmail() {
        guard let suggested = suggestedEmail, !suggested.isEmpty else { return }
        email = suggested
        suggestedEmail = nil
    }

    /// Clears the optional Phone field so an invalid entry never traps YouStep.
    public func clearPhone() {
        phone = ""
    }

    /// Confirms the currently visible identity & power choices and moves to AI setup.
    public func confirmYou() {
        guard canConfirmYou else { return }
        let wasShowingYou = step == .you
        confirmedIdentity = currentIdentityDraft
        if wasShowingYou && step == .ai {
            keep(.ai)
            return
        }
        advance()
    }
}
