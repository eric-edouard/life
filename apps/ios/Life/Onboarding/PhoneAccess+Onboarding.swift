import LifeWire
import LifeUI
import SwiftUI

extension PhoneAccess {
    /// Its mark: the setup list's 40 pt face and Settings' row icon.
    var symbol: String {
        switch self {
        case .notifications: "bell"
        case .pendant: "circle.circle"
        case .location: "mappin"
        case .microphone: "mic"
        case .health: "heart"
        }
    }
}
