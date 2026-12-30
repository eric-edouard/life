import Foundation
import LifeWire
import UserNotifications

/// What each notification plays (docs/glossary.md, "notification sound"), and the files iOS plays them from. A sound is
/// named by its content, so a file once here is kept for good. Whatever goes wrong, the notification plays the default.
public struct NotificationSounds: Sendable {
    /// `phone.notificationSounds` as last read, for the pairing it was read from.
    private struct Chosen: Codable, Equatable {
        let origin: URL
        let client: String?
        let kinds: [String: String]
    }

    private static let cacheKey = "notificationSounds"
    /// The system's own sound, chosen as such: it wins over a wider choice like any other.
    public static let systemDefault = "default"

    /// `Library/Sounds` of the app group (the app's own folder on the Mac), where iOS looks for a sound by its file's name.
    private let directory: URL
    /// UserDefaults is thread-safe; the SDK just doesn't mark it Sendable.
    nonisolated(unsafe) private let defaults: UserDefaults

    public init(directory: URL, defaults: UserDefaults) { (self.directory, self.defaults) = (directory, defaults) }

    /// Keeps his choice for each kind (`phone.notificationSounds`); whether it changed.
    @discardableResult
    public func save(_ value: SettingValue?, for target: PairingTarget) -> Bool {
        var kinds: [String: String] = [:]
        if case .record(let rows) = value {
            kinds = rows.compactMapValues(\.text)
        }
        let new = Chosen(origin: target.origin, client: target.clientID, kinds: kinds)
        let old = chosen
        guard new != old else { return false }
        guard let data = try? JSONEncoder().encode(new) else { return false }
        defaults.set(data, forKey: Self.cacheKey)
        return !(kinds.isEmpty && old == nil)
    }

    private var chosen: Chosen? {
        defaults.data(forKey: Self.cacheKey).flatMap { try? JSONDecoder().decode(Chosen.self, from: $0) }
    }

    /// The sound of a notification of `kind` (a push's, or `reminder`): `own`, its card's, reminder's or chat's, before
    /// his choice for the kind. Nil: none chosen.
    public func sound(own: String?, kind: String?, isDraftReady: Bool = false, for target: PairingTarget) -> String? {
        if let own { return own }
        guard let chosen, chosen.origin == target.origin, chosen.client == target.clientID else { return nil }
        let keys: [String] =
            switch kind {
            case "chat.message": ["message"]
            case "requestForOwner.new": isDraftReady ? ["draftReady", "request"] : ["request"]
            case "thread.answered": ["answer"]
            case "thread.failed": ["failure", "answer"]
            case "calendar.added": ["calendar"]
            case "exactAlert.matched": ["exactAlert"]
            case "voice.waiting": ["voiceWaiting"]
            case "reminder": ["reminder"]
            default: []
            }
        return keys.lazy.compactMap { chosen.kinds[$0] }.first
    }

    /// The name iOS plays `sound` by; nil for the default one, and for one whose file is not here.
    public func fileName(of sound: String?) -> String? {
        guard let sound, let file = file(of: sound), FileManager.default.fileExists(atPath: file.path) else {
            return nil
        }
        return file.lastPathComponent
    }

    /// Only an id Life makes names a file.
    private func file(of sound: String) -> URL? {
        guard sound.wholeMatch(of: /snd_[0-9a-f]{16}/) != nil else { return nil }
        return directory.appending(path: sound + ".wav")
    }

    /// Has `sound`'s file here, read from Life when missing: written whole beside its place, then moved there, since iOS
    /// may look for it at any moment. Whether it arrived just now.
    @discardableResult
    public func fetch(_ sound: String?, from api: any LifeAPI, for target: PairingTarget) async -> Bool {
        guard let sound, let file = file(of: sound), fileName(of: sound) == nil else { return false }
        do {
            let read = try await api.readNotificationSound(sound, for: target)
            defer { try? FileManager.default.removeItem(at: read) }
            try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
            let aside = directory.appending(path: ".\(UUID().uuidString)")
            defer { try? FileManager.default.removeItem(at: aside) }
            try FileManager.default.copyItem(at: read, to: aside)
            // The extension and the app may both bring it: the first one stands.
            try FileManager.default.moveItem(at: aside, to: file)
            return true
        } catch {
            return false
        }
    }

    /// Has the sound of every kind here: some pushes are shown with no read of Life, so theirs must be here before.
    public func fetchChosen(from api: any LifeAPI, for target: PairingTarget) async {
        guard let chosen, chosen.origin == target.origin, chosen.client == target.clientID else { return }
        for sound in Set(chosen.kinds.values) { await fetch(sound, from: api, for: target) }
    }

    /// The pairing is over: its choices go, and its sounds with them.
    public func clear() {
        defaults.removeObject(forKey: Self.cacheKey)
        let files = (try? FileManager.default.contentsOfDirectory(at: directory, includingPropertiesForKeys: nil)) ?? []
        for file in files where file.lastPathComponent.hasPrefix("snd_") {
            try? FileManager.default.removeItem(at: file)
        }
    }

    /// `content` playing `sound` in place of its own: as it is when none is chosen, and silent when it was, whatever is
    /// chosen.
    public func applying(_ sound: String?, to content: UNNotificationContent) -> UNNotificationContent {
        guard let sound, content.sound != nil, content.interruptionLevel != .passive,
            let copy = content.mutableCopy() as? UNMutableNotificationContent
        else { return content }
        copy.sound = fileName(of: sound).map { UNNotificationSound(named: UNNotificationSoundName($0)) } ?? .default
        return copy
    }
}
