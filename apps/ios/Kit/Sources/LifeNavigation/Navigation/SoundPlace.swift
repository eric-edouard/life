import LifeWire

/// What a chosen notification sound is for: a kind of notification, a messaging app, a person or one chat.
public enum SoundPlace: Hashable, Sendable {
    /// By its name in `phone.notificationSounds`.
    case kind(String)
    case source(String, name: String)
    case person(ref: String, name: String)
    case chat(ref: ChatRef, name: String)

    /// The system's own sound, chosen as such.
    public static let systemDefault = "default"
    private static let defaultName = "Default"

    /// Every kind in the page's order; those only a pendant causes last.
    private static let kinds: [(id: String, name: String)] = [
        ("message", "Messages"), ("request", "Questions from Life"), ("draftReady", "Drafts ready"),
        ("answer", "Answers from Life"), ("failure", "Something failed"), ("reminder", "Reminders"),
        ("exactAlert", "Reminders at a set time"), ("calendar", "Appointments"), ("voiceWaiting", "Recordings waiting"),
    ]

    public static func kinds(hasPendant: Bool) -> [Self] {
        kinds.filter { hasPendant || $0.id != "voiceWaiting" }.map { .kind($0.id) }
    }

    public var name: String {
        switch self {
        case .kind(let kind): Self.kinds.first { $0.id == kind }?.name ?? kind
        case .source(_, let name), .person(_, let name), .chat(_, let name): name
        }
    }

    /// What it plays with no choice of its own; nil: the system's own sound.
    private var fallback: String? {
        switch self {
        case .kind("draftReady"): "Questions from Life"
        case .kind("failure"): "Answers from Life"
        case .kind: nil
        case .source: "Messages"
        case .person, .chat: "other messages"
        }
    }

    /// The mark that holds it; nil for a kind, which is a part of the setting.
    public var scope: ChatMarksChange.Scope? {
        switch self {
        case .kind: nil
        case .source(let source, _): .source(source)
        case .person(let ref, _): .person(ref)
        case .chat(let ref, _): .chats([ChatMarksChange.Chat(ref)])
        }
    }

    /// What it names outside this phone; nil for a kind.
    public var ref: String? {
        switch self {
        case .kind: nil
        case .source(let source, _): source
        case .person(let ref, _): ref
        case .chat(let ref, _): ref.description
        }
    }

    /// Its own choice as Life last said it: a sound's id, `default`, or nil.
    public func chosen(in view: SettingsView?) -> String? {
        switch self {
        case .kind(let kind):
            guard case .record(let kinds) = view?.setting(SettingsMap.notificationSounds)?.value,
                let sound = kinds[kind]?.text
            else { return nil }
            // With nothing wider to follow, the default chosen and nothing chosen are one.
            return fallback == nil && sound == Self.systemDefault ? nil : sound
        case .source(let source, _): return view?.ownSounds?.sources[source]
        case .person(let ref, _): return view?.ownSounds?.people.first { $0.ref == ref }?.sound
        case .chat(let ref, _): return view?.ownSounds?.chats.first { $0.ref == ref }?.sound
        }
    }

    /// One sound he can pick.
    public struct Option: Hashable, Sendable, Identifiable {
        public var id: String { sound ?? "" }
        /// What Life keeps: nil clears the choice.
        public let sound: String?
        public let name: String
        public var detail: String?

        /// Whether it has a sound of its own to play: the system's can't be played from an app.
        public var isPlayable: Bool { sound.map { $0 != systemDefault } ?? false }
    }

    public func options(in view: SettingsView?) -> [Option] {
        let usual = "Your device’s usual sound"
        let first: [Option] =
            fallback.map {
                [
                    Option(sound: nil, name: "Same as \($0)"),
                    Option(sound: Self.systemDefault, name: Self.defaultName, detail: usual),
                ]
            } ?? [Option(sound: nil, name: Self.defaultName, detail: usual)]
        let sounds = view?.setting(SettingsMap.notificationSounds)?.sounds ?? []
        return first + sounds.map { Option(sound: $0.id, name: $0.name) }
    }

    /// What it plays, in words. A sound this read doesn't name is unknown.
    public func words(for sound: String?, in view: SettingsView?) -> String {
        options(in: view).first { $0.sound == sound }?.name ?? "Unknown"
    }
}
