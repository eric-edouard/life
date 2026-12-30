import MacLink
import SwiftUI

/// The Mac app takes logins from a file only: iOS's transfer reaches the iPhone app, where they are kept.
extension View {
    func onLoginTransfer(_ receive: (UUID) -> Void) -> Self { self }
}

nonisolated func readLoginTransfer(_ token: UUID) async throws -> ImportParseResult { throw CancellationError() }

struct LoginTransferGuide: View {
    let source: LoginSource
    let useFile: () -> Void
    var body: some View { EmptyView() }
}

extension LoginSource {
    var sendsLogins: Bool { false }

    /// How to get a file out of it, the last resort.
    var fileSteps: [String] {
        switch self {
        case .apple:
            [
                "Open the Passwords app",
                "Choose File, then Export All Passwords to File",
                "Come back here and choose that file",
            ]
        case .onePassword:
            [
                "Open 1Password",
                "Choose File, then Export, then your account. Pick CSV, the kind of file Life reads",
                "Come back here and choose that file",
            ]
        case .chrome:
            [
                "Open Google Password Manager in Chrome",
                "Choose Settings, then Download file beside Export passwords",
                "Come back here and choose that file",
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
