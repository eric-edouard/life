import LifeConnector
import SwiftUI

/// The phone's light or dark, as `phone.appearance` says (`PhoneSettings` keeps it here): Auto follows the system.
/// Stored under the name it always had, so a pick made before Life held it survives.
enum Appearance: String, CaseIterable {
    case auto = "Auto", dark = "Dark", light = "Light"

    static let key = "appearance"

    static var stored: Appearance {
        UserDefaults.standard.string(forKey: key).flatMap(Appearance.init) ?? .auto
    }

    init(_ setting: PhoneSettingValues.Appearance) {
        switch setting {
        case .auto: self = .auto
        case .dark: self = .dark
        case .light: self = .light
        }
    }

    var scheme: ColorScheme? {
        switch self {
        case .auto: nil
        case .dark: .dark
        case .light: .light
        }
    }
}
