import LifeThreadState
import LifeUI
import MacLink
import SwiftUI

/// A website login typed by hand into this device's Keychain (`SavedLogins.importBatch([one])`). Twin of `AddCardSheet`.
/// Clears the typed password on save, close, and background; website and username survive a background trip.
struct AddLoginSheet: View {
    let savedLogins: SavedLogins
    let onSaved: () -> Void
    let close: () -> Void

    @Environment(\.scenePhase) private var scenePhase
    @State private var website = ""
    @State private var username = ""
    @State private var password = ""
    @State private var method = InlineFaceID.Method.passcode
    @State private var isSaving = false
    @State private var problem: String?
    @State private var isPasscodeMissing = false

    private var canSubmit: Bool {
        !isSaving
            && !website.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
            && !username.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
            && !password.isEmpty
    }

    var body: some View {
        VStack(alignment: .leading, spacing: Metrics.Spacing.s) {
            Text(
                "Saved on this \(DestinationCopy.device), behind \(VaultCopy.checkName(for: method)). Life asks before it uses it."
            )
            .font(.onboardingLead)
            .foregroundStyle(Palette.muted)
            .fixedSize(horizontal: false, vertical: true)
            .padding(.bottom, Metrics.Spacing.s)

            SignInField(prompt: "Website", text: $website, content: .URL)
            Text("The address of its sign-in page, like accounts.shop.example.")
                .font(.line)
                .foregroundStyle(Palette.muted)
                .fixedSize(horizontal: false, vertical: true)
                .padding(.horizontal, Metrics.Spacing.content)
                .padding(.bottom, Metrics.Spacing.xs)

            SignInField(prompt: "Username or email", text: $username, content: .username)
            SignInField(prompt: "Password", text: $password, content: .newPassword, isSecret: true)

            if let text = problem ?? (isPasscodeMissing ? DestinationCopy.setPasscode : nil) {
                Text(text)
                    .font(.line)
                    .foregroundStyle(Palette.flag)
                    .fixedSize(horizontal: false, vertical: true)
                    .accessibilityIdentifier(AID.vaultLoginProblem)
            }

            Button("Save login", action: save)
                .buttonStyle(.pill(.filled, isBusy: isSaving, busyStatus: isSaving ? "Saving" : nil))
                .frame(maxWidth: .infinity)
                .disabled(!canSubmit)
                .padding(.top, Metrics.Spacing.s)
                .accessibilityIdentifier(AID.vaultLoginSave)
        }
        .privacySensitive()
        .opacity(scenePhase == .active ? 1 : 0)
        .task { method = await LifeStore.ownerCheckMethod() }
        .onChange(of: scenePhase) { _, next in
            if next == .background {
                password = ""
            }
        }
        .task(id: scenePhase) {
            guard scenePhase == .active, isPasscodeMissing else { return }
            isPasscodeMissing = !(await SavedLogins.readDeviceHasPasscode())
        }
        .onChange(of: [website, username, password]) { problem = nil }
        .onDisappear { (website, username, password) = ("", "", "") }
        .sheetScroll { SheetHeader(title: "Add a login", close: close) }
        .fittedSheet()
    }

    private func save() {
        guard !isSaving else { return }
        guard LoginImport.origin(of: website) != nil else {
            problem = "Type the address of an https website."
            return
        }
        guard let candidate = LoginImport.login(address: website, account: username, password: password) else {
            problem = "Type the username and the password."
            return
        }
        isSaving = true
        problem = nil
        Task { await store(candidate) }
    }

    private func store(_ candidate: ImportCandidate) async {
        let outcome = await savedLogins.importBatch([candidate], reason: "Save login")
        isSaving = false
        if outcome.saved == 1 || outcome.updated == 1 {
            password = ""
            Haptics.play(.success)
            onSaved()
            close()
        } else if outcome.skipped == 1 {
            problem = "Life already has this login. Delete it first if the password changed."
        } else if outcome.refusal == .cancelled {
            problem = nil
        } else if outcome.refusal == .noPasscode {
            isPasscodeMissing = true
            problem = nil
        } else {
            problem = "Couldn’t save this login. Nothing was changed."
        }
    }
}
