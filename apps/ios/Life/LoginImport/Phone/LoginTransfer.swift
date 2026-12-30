import AuthenticationServices
import LifeUI
import MacLink
import SwiftUI

extension View {
    /// Another password app sent its logins (`LifeLoginImport` makes iOS offer Life there): the token to read them once.
    func onLoginTransfer(_ receive: @escaping (UUID) -> Void) -> some View {
        onContinueUserActivity(ASCredentialExchangeActivity) { activity in
            if let token = activity.userInfo?[ASCredentialImportToken] as? UUID { receive(token) }
        }
    }
}

/// Reads and parses a transfer off the main actor.
@concurrent nonisolated func readLoginTransfer(_ token: UUID) async throws -> ImportParseResult {
    LoginImport.parseTransfer(try await ASCredentialImportManager().importCredentials(token: token).accounts)
}

/// The way in from one app with no file: the film, and the button that opens that app with the film over it.
struct LoginTransferGuide: View {
    let source: LoginSource
    let useFile: () -> Void
    @State private var guide = FloatingGuide()
    @State private var isOpening = false
    @State private var couldNotOpen = false

    var body: some View {
        VStack(spacing: Metrics.Spacing.l) {
            LoginGuideFilm(source: source, guide: guide)
            if couldNotOpen {
                Text("Open \(source.appName) yourself, then follow the steps.")
                    .font(.onboardingLead).foregroundStyle(Palette.flag)
                    .multilineTextAlignment(.center)
            }
            VStack(spacing: Metrics.Spacing.xs) {
                Button("Open \(source.appName)", action: open)
                    .buttonStyle(.pill(.filled, isBusy: isOpening))
                    .accessibilityIdentifier("logins.openApp")
                QuietChip(title: "Use a file instead", action: useFile)
            }
        }
        .onDisappear { guide.end() }
    }

    private func open() {
        guard !isOpening, let link = source.appLink else { return }
        (isOpening, couldNotOpen) = (true, false)
        Task {
            _ = await guide.float()
            if await !UIApplication.shared.open(link) {
                guide.end()
                couldNotOpen = true
            }
            isOpening = false
        }
    }
}

extension LoginSource {
    /// Whether it can send its logins here with no file.
    var sendsLogins: Bool { !steps.isEmpty }

    /// How to get a file out of it, the last resort.
    var fileSteps: [String] {
        switch self {
        case .apple:
            [
                "Open Settings, then Apps, then Safari",
                "Tap Export, keep only Passwords, then Save to Downloads",
                "Come back here and choose that file",
            ]
        case .onePassword:
            [
                "On your computer, open 1Password",
                "Choose File, then Export, then your account. Pick CSV, the kind of file Life reads",
                "Send that file to this iPhone, then choose it here",
            ]
        case .chrome:
            [
                "On your computer, open Google Password Manager in Chrome",
                "Choose Settings, then Download file beside Export passwords",
                "Send that file to this iPhone, then choose it here",
            ]
        case .other:
            [
                "In your password app, look for Export",
                "If it asks for a format, pick CSV, the kind of file Life reads",
                "Come back here and choose that file",
            ]
        }
    }
}
