import Wire
import Foundation

/// The container the app shares with its widgets and controls (and, on the Watch, the app with its complications).
nonisolated enum AppGroup {
    /// `group.<PHONE_BUNDLE_ID>` (project.yml), from the target's Info.plist: a target without it is a build mistake.
    private static let id: String = {
        guard let id = Bundle.main.object(forInfoDictionaryKey: "LifeAppGroup") as? String else {
            preconditionFailure("LifeAppGroup missing from this target’s Info.plist (project.yml)")
        }
        return id
    }()
    /// Falls back to the app's own defaults where the group isn't provisioned (unsigned simulator builds).
    /// UserDefaults is thread-safe; the SDK just doesn't mark it Sendable.
    nonisolated(unsafe) static let defaults = UserDefaults(suiteName: id) ?? .standard

    /// An event another process of the app recorded (the notification extension's: ids, states and counts only), as it
    /// happened; the app sends it on at its next start in the foreground (`takeKeptEvents`, in `LifeApp`).
    struct KeptEvent: Codable {
        let name: String
        let at: Date
        let fields: [String: String]
    }

    static func keep(event name: String, _ fields: [String: String]) {
        // ponytail: read-modify-write across processes may lose one event of two kept at the same instant; a log line.
        let kept = takeKeptEvents() + [KeptEvent(name: name, at: .now, fields: fields)]
        defaults.set(try? JSONEncoder().encode(kept.suffix(50)), forKey: Key.keptEvents)
    }

    /// The events kept by `keep`, oldest first, taken once.
    static func takeKeptEvents() -> [KeptEvent] {
        defer { defaults.removeObject(forKey: Key.keptEvents) }
        return defaults.data(forKey: Key.keptEvents).flatMap { data in
            try? JSONDecoder.json().decode([KeptEvent].self, from: data)
        }
            ?? []
    }

    /// The notification extension kept a thread exchange Life pushed (`ThreadNotificationCache`): a Darwin
    /// notification, on the phone only, carrying nothing. Life's thread pushes are alerts and never wake the app, so
    /// the app, running in the background on its pendant, reads the thread again on it (a "Hey Life" ask's end).
    static var threadCachedPing: String { "\(id).thread-cached" }

    static func pingThreadCached() {
        CFNotificationCenterPostNotification(
            CFNotificationCenterGetDarwinNotifyCenter(), CFNotificationName(threadCachedPing as CFString), nil, nil,
            true)
    }

    /// The group's folder; nil where the group isn't provisioned. The Mac app has no group and no extension, yet macOS
    /// answers a path it can't write: there each caller uses the app's own folder.
    static var container: URL? {
        ProcessInfo.processInfo.isMacCatalystApp
            ? nil : FileManager.default.containerURL(forSecurityApplicationGroupIdentifier: id)
    }

    /// Serializes token rotation with the notification extension.
    static var refreshLock: URL {
        (container ?? URL.applicationSupportDirectory).appending(path: "oauth-refresh.lock")
    }

    /// People's pictures (`PictureCache`), in the group's caches, where they have always been kept; the target's own
    /// caches where the group isn't provisioned.
    static var pictures: URL { caches.appending(path: "person-pictures") }

    /// Where iOS looks for the sound a notification names (`NotificationSounds`): the group's, or the Mac app's own.
    static var sounds: URL {
        (container?.appending(path: "Library") ?? URL.libraryDirectory).appending(path: "Sounds")
    }

    /// The group's caches: in no backup.
    static var caches: URL {
        container?.appending(path: "Library/Caches") ?? URL.cachesDirectory
    }

    /// What he shared to Life from another app, until the composer takes it (Kit's `SharedInbox`).
    static var shares: URL {
        (container ?? URL.cachesDirectory).appending(path: "shared-to-life")
    }

    /// Every key the app shares with its widgets and the Watch. Never rename one: a reader on the old name finds nothing.
    enum Key {
        /// `PendantSnapshot`: widgets, the control and Shortcuts.
        static let pendantSnapshot = "pendantSnapshot"
        /// `PendantState` (`paired`, `undecided`, `absent`): widgets and controls.
        static let pendantState = "pendantState"
        /// `RecordingGlance` as the Watch last received it.
        static let recordingGlance = "recordingGlance"
        /// `WatchSnapshot` (waiting cards, next event, active work) as the Watch last received it.
        static let watchSnapshot = "watchSnapshot"
        /// The Watch face's note (`FaceNote`).
        static let faceNote = "faceNote"
        /// Events the notification extension recorded, waiting for the app (`keep`).
        static let keptEvents = "keptEvents"
    }
}
