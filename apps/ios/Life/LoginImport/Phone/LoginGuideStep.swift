import SwiftUI

/// One tap of a transfer, as the film shows it: what to do, and where it is on the screen.
struct LoginGuideStep: Equatable {
    enum Place: Equatable {
        /// Apple Passwords' own screens, as on iOS 27: its home, the menu of its •••, its list, and "Export Passwords".
        case passwordsHome, passwordsMenu, passwordsSelectAll, passwordsContinue
        /// A screen of an app Life has not walked: only the button, in its corner, or the row to tap.
        case button(String, Alignment)
        case row(String)
        /// iOS's own list of apps that can take the logins, with Life in it, then its last question.
        case destination, confirm
    }

    let words: String
    let place: Place
}

extension LoginSource {
    /// The steps after its app opens. The last three are iOS's own screens, the same for every app.
    /// Apple Passwords' were walked on iOS 27.3; the others follow each maker's help page.
    var steps: [LoginGuideStep] {
        let arrive = [
            LoginGuideStep(words: "Tap Life, then Continue", place: .destination),
            LoginGuideStep(words: "Tap Continue in “Life”", place: .confirm),
        ]
        switch self {
        case .apple:
            return [
                LoginGuideStep(words: "Tap ••• at the top right", place: .passwordsHome),
                LoginGuideStep(words: "Tap Export Data to Another App", place: .passwordsMenu),
                LoginGuideStep(words: "Tap Select All at the bottom", place: .passwordsSelectAll),
                LoginGuideStep(words: "Tap Continue, then Continue again", place: .passwordsContinue),
            ] + arrive
        case .onePassword:
            return [
                LoginGuideStep(
                    words: "Unlock it, then tap your account at the top left", place: .button("Account", .topLeading)),
                LoginGuideStep(words: "Tap Settings, then Advanced", place: .row("Advanced")),
                LoginGuideStep(words: "Tap Start Export", place: .row("Start Export")),
            ] + arrive
        case .chrome:
            return [
                LoginGuideStep(words: "Tap •••, then Settings", place: .button("•••", .bottomTrailing)),
                LoginGuideStep(words: "Tap Autofill and passwords", place: .row("Autofill and passwords")),
                LoginGuideStep(words: "Tap Password Manager", place: .row("Password Manager")),
                LoginGuideStep(words: "Tap Settings, then Export data", place: .row("Export data")),
                LoginGuideStep(words: "Select all, then tap Continue", place: .button("Continue", .topTrailing)),
            ] + arrive
        case .other: return []
        }
    }

    /// Opens the app itself. Apple's link is undocumented, and any of them can fail: the guide then says to open it.
    var appLink: URL? {
        switch self {
        case .apple: URL(string: "apple-otpauth-migration://")
        case .onePassword: URL(string: "onepassword://")
        case .chrome: URL(string: "googlechrome://")
        case .other: nil
        }
    }
}
