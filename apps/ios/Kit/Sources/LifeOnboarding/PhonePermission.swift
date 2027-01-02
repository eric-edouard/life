import LifeWire

/// One thing iOS lets Life do on this iPhone, as Settings' Permissions lists it: what he gets from it, then its name.
public enum PhonePermission: String, CaseIterable, Sendable {
    case notifications, microphone, location, bluetooth, camera, health, focus, alarms, liveActivities

    public var name: String {
        switch self {
        case .notifications: "Notifications"
        case .microphone: "Microphone"
        case .location: "Location"
        case .bluetooth: "Bluetooth"
        case .camera: "Camera"
        case .health: "Health"
        case .focus: "Focus"
        case .alarms: "Alarms"
        case .liveActivities: "Live Activities"
        }
    }

    public var gain: String {
        switch self {
        case .notifications: "Life can reach you"
        case .microphone: "Ask Life by voice"
        case .location: "Where each day happened"
        case .bluetooth: "Saves what your pendant hears"
        case .camera: "Scan a code, send a photo"
        case .health: "How you slept and moved"
        case .focus: "Quiet while you focus"
        case .alarms: "Alarm reminders ring on time"
        case .liveActivities: "Answers on your Lock Screen"
        }
    }

    /// Life asks for it at setup, so not asked yet is missing. The others are asked where he first uses them.
    public var isAskedAtSetup: Bool { [.notifications, .location, .health].contains(self) }
}

/// Settings' Permissions, from what iOS says of each (pure).
public struct PhonePermissions: Equatable, Sendable {
    public struct Line: Equatable, Sendable, Identifiable {
        public let permission: PhonePermission
        public let status: PhoneAccess.Status
        public var id: PhonePermission { permission }

        public init(_ permission: PhonePermission, _ status: PhoneAccess.Status) {
            (self.permission, self.status) = (permission, status)
        }

        /// iOS can still be asked, right here. Microphone and Focus too: his to allow or leave without flagging missing.
        public var canAsk: Bool {
            status == .notAsked && (permission.isAskedAtSetup || permission == .microphone || permission == .focus)
        }

        public var isMissing: Bool {
            status == .notAsked && permission.isAskedAtSetup || PhoneAccess.needsSettings(status)
        }

        /// Its name, and what iOS holds back.
        public var words: String {
            let name = permission.name
            return switch status {
            case .allowed, .skipped: name
            case .notAsked: canAsk ? "\(name), not allowed yet" : "\(name), asked when you first use it"
            case .off: "\(name), not allowed"
            case .half: "\(name), iPhone asks again for Always"
            // iOS never tells an app that he refused it.
            case .asked: "\(name), asked. iPhone keeps your answer to itself."
            case .limited(.quiet): "\(name), delivered quietly"
            case .limited(.whileOpen): "\(name), only while the app is open"
            case .limited(.approximate): "\(name), approximate only"
            }
        }
    }

    /// What is missing first, the rest in Life's order.
    public let lines: [Line]

    public init(_ lines: [Line]) {
        let shown = lines.filter { $0.status != .skipped }
        self.lines = shown.filter(\.isMissing) + shown.filter { !$0.isMissing }
    }

    public var missing: Int { lines.count(where: \.isMissing) }

    /// Only iOS Settings can change one of them.
    public var needsSettings: Bool { lines.contains { PhoneAccess.needsSettings($0.status) } }

    /// `device`: "your iPhone", or "this Mac" in the Mac app.
    public func lead(device: String) -> String {
        if lines.isEmpty { return "Unknown right now." }
        if missing > 0 { return "What \(device) lets Life do, and what is missing." }
        return "Nothing is missing, as far as \(device) tells."
    }

    /// The row that opens it.
    public var summary: String? {
        lines.isEmpty ? nil : missing == 0 ? "Nothing missing" : "\(missing) missing"
    }
}
