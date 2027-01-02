import LifeWire
import LifeNavigation

/// Who Life names in his recordings: three switches read as one choice, off, the people he named, or its suggestions
/// too. Any other mix is his own.
public enum SpeakerNames: String, Hashable, Sendable, CaseIterable {
    case off, named, suggestions, custom

    /// Nil: Life couldn't read one of the switches, or didn't send it.
    public init?(_ settings: [Setting]) {
        let switches = SettingsMap.speakerNames.map { key in settings.first { $0.key == key && !$0.isUnavailable } }
        guard !switches.contains(where: { $0 == nil }) else { return nil }
        let isOn = switches.map { $0?.value.isOn == true }
        self = Self.allCases.first { $0.isOn == isOn } ?? .custom
    }

    /// Each switch for this choice, in `SettingsMap.speakerNames`' order; nil for his own mix.
    public var isOn: [Bool]? {
        switch self {
        case .off: [false, false, false]
        case .named: [true, false, false]
        case .suggestions: [true, true, true]
        case .custom: nil
        }
    }

    public var words: String {
        switch self {
        case .off: "Off"
        case .named: "People you named"
        case .suggestions: "Also suggestions"
        case .custom: "Custom"
        }
    }
}
