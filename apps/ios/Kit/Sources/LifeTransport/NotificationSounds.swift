import Foundation
import LifeWire
import UserNotifications

/// What each notification plays (docs/glossary.md, "notification sound"), and the files iOS plays them from. A sound is
/// named by its content, so a file once here is kept for good. Whatever goes wrong, the notification plays the default.
public struct NotificationSounds: Sendable {
    /// `phone.notificationSounds` as last read, by kind, under `cacheKey`; under `pairingKey`, the pairing it was read from.
    private static let cacheKey = "notificationSounds"
    private static let pairingKey = "notificationSoundsPairing"
    /// The system's own sound, chosen as such: it wins over a wider choice like any other.
    public static let systemDefault = "default"

    /// `Library/Sounds` of the app group (the app's own folder on the Mac), where iOS looks for a sound by its file's name.
    private let directory: URL
    /// Kept by suite name so this struct stays Sendable without marking `UserDefaults` unsafe.
    private let suiteName: String?

    private var defaults: UserDefaults {
        suiteName.flatMap(UserDefaults.init(suiteName:)) ?? .standard
    }

    public init(directory: URL, suiteName: String?) { (self.directory, self.suiteName) = (directory, suiteName) }

    /// Keeps his choice for each kind (`phone.notificationSounds`); whether it changed.
    @discardableResult
    public func save(_ value: SettingValue?, for target: PairingTarget) -> Bool {
        var kinds: [String: String] = [:]
        if case .record(let rows) = value {
            kinds = rows.compactMapValues(\.text)
        }
        let old = chosen(for: target)
        // Another pairing's choices go first: read half way, these are nobody's, never the wrong one's.
        defaults.removeObject(forKey: Self.pairingKey)
        defaults.set(kinds, forKey: Self.cacheKey)
        defaults.set(Self.name(of: target), forKey: Self.pairingKey)
        return kinds != old
    }

    private static func name(of target: PairingTarget) -> [String] {
        [target.origin.absoluteString, target.clientID ?? ""]
    }

    /// His choice for each kind; none for a pairing other than the one it was read from.
    private func chosen(for target: PairingTarget) -> [String: String] {
        guard defaults.stringArray(forKey: Self.pairingKey) == Self.name(of: target) else { return [:] }
        return defaults.dictionary(forKey: Self.cacheKey) as? [String: String] ?? [:]
    }

    /// The sound of a notification of `kind` (a push's, or `reminder`): `own`, its card's, reminder's or chat's, before
    /// his choice for the kind. Nil: none chosen.
    public func sound(own: String?, kind: String?, isDraftReady: Bool = false, for target: PairingTarget) -> String? {
        if let own { return own }
        let chosen = chosen(for: target)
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
        return keys.lazy.compactMap { chosen[$0] }.first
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

    /// Has `sound`'s file here, read from Life when missing, waiting `wait` at most: by default as long as a chat's
    /// picture, since a notification's words are waiting. Whether it arrived just now.
    @discardableResult
    public func fetch(
        _ sound: String?, from api: any NotificationSoundsLifeAPI, for target: PairingTarget,
        within wait: Duration = .seconds(4)
    ) async -> Bool {
        guard let sound, let file = file(of: sound), fileName(of: sound) == nil else { return false }
        return await withTaskGroup(of: Bool.self) { group in
            group.addTask { await bring(sound, to: file, from: api, for: target) }
            group.addTask {
                do { try await Task.sleep(for: wait) } catch { return false }
                return false
            }
            defer { group.cancelAll() }
            return await group.next() ?? false
        }
    }

    /// `sound`'s audio, to hear it; nil when it can't be had.
    public func audio(of sound: String, from api: any NotificationSoundsLifeAPI, for target: PairingTarget) async
        -> Data?
    {
        await fetch(sound, from: api, for: target, within: .seconds(20))
        return file(of: sound).flatMap { FileManager.default.contents(atPath: $0.path) }
    }

    private func bring(
        _ sound: String, to file: URL, from api: any NotificationSoundsLifeAPI, for target: PairingTarget
    ) async -> Bool {
        do {
            let read = try await api.readNotificationSound(sound, for: target)
            let audio = try Data(contentsOf: read)
            try FileManager.default.removeItem(at: read)
            try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
            // Whole or not at all: iOS may look for it at any moment, and the app and its extension may both bring it.
            try audio.write(to: file, options: .atomic)
            return true
        } catch {
            return false
        }
    }

    /// Has the sound of every kind here: some pushes are shown with no read of Life, so theirs must be here before.
    public func fetchChosen(from api: any NotificationSoundsLifeAPI, for target: PairingTarget) async {
        for sound in Set(chosen(for: target).values) {
            await fetch(sound, from: api, for: target, within: .seconds(60))
        }
    }

    /// The pairing is over: its choices go, and its sounds with them.
    public func clear() {
        defaults.removeObject(forKey: Self.pairingKey)
        defaults.removeObject(forKey: Self.cacheKey)
        do {
            let files = try FileManager.default.contentsOfDirectory(at: directory, includingPropertiesForKeys: nil)
            for file in files where file.lastPathComponent.hasPrefix("snd_") {
                try FileManager.default.removeItem(at: file)
            }
        } catch {
            // No sound was ever kept. One left behind is only audio under a name no choice points to any more.
            return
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
