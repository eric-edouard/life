import Foundation
import LifeWire

/// Where his passwords are now, and how they leave it for Life.
enum LoginSource: String, CaseIterable, Identifiable {
    case apple, onePassword, chrome, other

    var id: Self { self }

    var name: String {
        switch self {
        case .apple: "Apple Passwords"
        case .onePassword: "1Password"
        case .chrome: "Google Chrome"
        case .other: "Another app"
        }
    }

    /// As the button that opens it says it.
    var appName: String {
        switch self {
        case .apple: "Passwords"
        case .chrome: "Chrome"
        case .onePassword, .other: name
        }
    }

    var product: KnownProduct? {
        switch self {
        case .apple: .apple
        case .onePassword: .onePassword
        case .chrome: .google
        case .other: nil
        }
    }
}
