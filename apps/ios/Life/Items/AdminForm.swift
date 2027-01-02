import LifeActions
import LifeNavigation
import LifeTransport
import LifeUI
import LifeWire
import MacLink
import SwiftUI

/// One card's approvals: only `run` starts one, and only his tap calls it, never a view coming on screen.
@MainActor @Observable final class AdminAttempt {
    private(set) var isBusy = false
    private(set) var said: String?

    func run(
        _ life: LifeStore, _ card: RequestForOwner, typed: String?, computer: String, for paired: PairedLife?
    ) {
        guard !isBusy, !life.isOutOfReach, let paired else { return }
        (isBusy, said) = (true, nil)
        Task {
            defer { isBusy = false }
            do {
                switch try await life.runAsAdmin(card, typed: typed, computer: computer, for: paired) {
                case .sent(.accepted), .notSent: break
                case .sent(.refused): said = "\(computer) didn’t accept that password."
                case .sent(.notAsked): said = "macOS didn’t ask for the password, so nothing ran."
                }
            } catch {
                said = MCPError.of(error).reason
            }
        }
    }
}

/// An admin command card's approval (Vault plan, section 4), under the command it shows. The first time he types the
/// computer's password, then biometrics, then it is sent; later his tap has biometrics read the one this phone keeps. The field is
/// emptied on send, on close and when the app leaves the front. How the command ended comes back on the card.
struct AdminForm: View {
    let requestForOwner: RequestForOwner
    let command: AdminCommand
    let attempt: AdminAttempt
    @Environment(LifeStore.self) private var life
    @Environment(VaultStore.self) private var vault
    @Environment(\.scenePhase) private var scenePhase

    @State private var password = ""
    @FocusState private var isTyping: Bool
    @State private var isKept = false
    /// The Life the form was opened for: the password goes there or nowhere.
    @State private var paired: PairedLife?

    var body: some View {
        VStack(alignment: .leading, spacing: Metrics.Spacing.s) {
            if !isKept {
                SignInField(prompt: "Computer password", text: $password, content: .password, isSecret: true)
                    .focused($isTyping)
                    .submitLabel(.go)
                    .onSubmit(run)
                    .accessibilityIdentifier(AID.adminPassword(requestForOwner.ref))
            }
            Button(action: run) {
                if attempt.isBusy { Spinner(size: .small) } else { Text("Run once") }
            }
            .buttonStyle(.pill(.filled, size: .compact))
            .disabled(!canRun)
            .accessibilityIdentifier(AID.adminRun(requestForOwner.ref))
            if let said = attempt.said {
                Text(said).font(.line).foregroundStyle(Palette.flag)
                    .fixedSize(horizontal: false, vertical: true)
                    .accessibilityIdentifier(AID.adminSaid(requestForOwner.ref))
            }
            Text(note).font(.line).foregroundStyle(Palette.muted)
                .fixedSize(horizontal: false, vertical: true)
        }
        // While he types, Run once stays above the keyboard.
        .isEditedDraft(isTyping)
        .onAppear {
            if paired == nil { paired = life.pairedLife }
            // Turning Unlock off elsewhere forgets it: the field comes back.
            isKept = life.isMacPasswordKept
        }
        .onChange(of: attempt.isBusy) { isKept = life.isMacPasswordKept }
        .onDisappear { password = "" }
        .onChange(of: scenePhase) { _, phase in
            if phase == .background { password = "" }
        }
    }

    private var note: String {
        if isKept {
            return "Used once on \(command.computer). It stays on this phone behind \(PhoneBiometry.current.name)."
        }
        return vault.macPassword.canKeep
            ? "Used once on \(command.computer), then kept on this phone behind \(PhoneBiometry.current.name)."
            : "Used once on \(command.computer). Biometrics are unavailable, so it isn’t kept."
    }

    private var canRun: Bool { !attempt.isBusy && (isKept || !password.isEmpty) && !life.isOutOfReach && paired != nil }

    private func run() {
        guard canRun else { return }
        let typed = isKept ? nil : password
        password = ""
        attempt.run(life, requestForOwner, typed: typed, computer: command.computer, for: paired)
    }
}
