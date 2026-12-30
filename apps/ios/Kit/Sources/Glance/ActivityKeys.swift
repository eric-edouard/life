import CryptoKit
import Darwin
import Foundation
import Security

/// One pairing's key and its replay cursors move together. No key is created when a read fails.
package struct ActivityBinding: Codable, Equatable, Sendable {
    let owner: String
    package let generation: Int64
    package let key: Data?
    var receipts: [UUID: Receipt] = [:]

    struct Receipt: Codable, Equatable, Sendable {
        let sequence: Int64
        let event: String
        let digest: Data
        let at: Date
    }

    mutating func accept(_ packet: ActivityPacket, state: LifeActivityState, digest: Data, now: Date) throws {
        // ActivityKit can retain eight hours of activity and four more hours of its final state.
        let cutoff = now.addingTimeInterval(-12 * 3600)
        guard let at = state.at, at >= cutoff, packet.sequence > 0 else { throw ActivityFailure.invalid }
        if let prior = receipts[state.id] {
            if prior.sequence == packet.sequence, prior.digest == digest, prior.event == packet.event { return }
            guard prior.event != "end", packet.event != "start", prior.sequence < packet.sequence else {
                throw ActivityFailure.invalid
            }
        }
        receipts = receipts.filter { $0.value.at >= cutoff }
        receipts[state.id] = Receipt(sequence: packet.sequence, event: packet.event, digest: digest, at: at)
    }
}

enum ActivityFailure: Error { case invalid, unavailable }

/// What the process that draws a Live Activity opens it with. On a device iOS gives that process neither the Keychain
/// nor a writable App Group, so the app keeps this copy there: readable after the first unlock, in no backup.
package struct ActivityDrawingCopy: Sendable {
    package static let options: Data.WritingOptions = [.atomic, .completeFileProtectionUntilFirstUserAuthentication]
    let folder: URL

    package init(directory: URL) { folder = directory.appending(path: "activity-keys") }

    /// Opens with the copy and keeps nothing: only the app holds what it accepted.
    package func draw(_ account: String, edit: (inout ActivityBinding?) throws -> Void) throws {
        let copy = try read(account)
        var held: ActivityBinding? = copy
        try edit(&held)
        guard held?.generation == copy.generation else { throw ActivityFailure.unavailable }
    }

    /// Follows the Keychain (`save`). A withdrawn key leaves here first, so a failure never leaves it readable.
    package func follow(_ held: ActivityBinding?, account: String, save: () throws -> Void) throws {
        let file = folder.appending(path: account)
        guard let held, held.key != nil else {
            do { try FileManager.default.removeItem(at: file) } catch CocoaError.fileNoSuchFile {}
            try save()
            return
        }
        try save()
        // The app can accept an update before the widget draws the one before: only an end closes an activity here.
        let copy = ActivityBinding(
            owner: "", generation: held.generation, key: held.key, receipts: held.receipts.filter { $1.event == "end" })
        do {
            if try read(account) == copy { return }
        } catch {
            // Missing or damaged: written again below.
        }
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        var excluded = URLResourceValues()
        excluded.isExcludedFromBackup = true
        var folder = folder
        try folder.setResourceValues(excluded)
        try JSONEncoder().encode(copy).write(to: file, options: Self.options)
    }

    private func read(_ account: String) throws -> ActivityBinding {
        try JSONDecoder().decode(ActivityBinding.self, from: Data(contentsOf: folder.appending(path: account)))
    }
}

/// The app's Keychain item is the authority; a short lock serializes its read/replace. The widget only draws.
public struct ActivityKeys: Sendable {
    public static func device(directory: URL?) -> ActivityKeys {
        ActivityKeys { account, edit in
            guard let directory else { throw ActivityFailure.unavailable }
            if Bundle.main.bundleURL.pathExtension == "appex" {
                try ActivityDrawingCopy(directory: directory).draw(account, edit: edit)
            } else {
                try transact(account, directory: directory, edit: edit)
            }
        }
    }

    public func registration(
        owner: String, enabled: Bool, replacing: Int64?, above: Int64
    ) throws -> (generation: Int64, key: Data?) {
        let held = try binding(owner: owner, enabled: enabled, replacing: replacing, above: above)
        return (held.generation, held.key)
    }

    package let transaction: @Sendable (String, (inout ActivityBinding?) throws -> Void) throws -> Void

    package init(transaction: @escaping @Sendable (String, (inout ActivityBinding?) throws -> Void) throws -> Void) {
        self.transaction = transaction
    }

    package func binding(
        owner: String, enabled: Bool, replacing: Int64? = nil, above: Int64 = 0, account: String = "remote"
    ) throws -> ActivityBinding {
        var result: ActivityBinding?
        try transaction(account) { held in
            if let replacing {
                guard held?.owner == owner, held?.generation == replacing, held?.key != nil else {
                    throw ActivityFailure.unavailable
                }
            }
            if held?.owner != owner || (held?.key != nil) != enabled || replacing != nil {
                let floor = max(held?.generation ?? 0, above)
                guard floor >= 0, floor < 9_007_199_254_740_991 else { throw ActivityFailure.invalid }
                let generation = max(Int64(Date.now.timeIntervalSince1970 * 1000), floor + 1)
                let key = enabled ? SymmetricKey(size: .bits256).withUnsafeBytes { Data($0) } : nil
                // A restored sender can reseal old snapshots under a fresh key for this same grant.
                let receipts = held?.owner == owner ? held?.receipts ?? [:] : [:]
                held = ActivityBinding(owner: owner, generation: generation, key: key, receipts: receipts)
            }
            result = held
        }
        guard let result else { throw ActivityFailure.unavailable }
        return result
    }

    public func forget() throws {
        try transaction("remote") { held in
            if let current = held {
                held = ActivityBinding(owner: "", generation: current.generation, key: nil)
            }
        }
    }

    /// Resolves `LifeActivityKeyGroup` from `Info.plist`, stripping a leading `.` on unsigned simulator builds where
    /// `DEVELOPMENT_TEAM` is empty and rejecting unexpanded build variables (`$(...)`).
    package static func accessGroup(from raw: String?, suffix: String = "") -> String? {
        guard let raw, !raw.isEmpty, !raw.contains("$(") else { return nil }
        let normalized = raw.hasPrefix(".") ? String(raw.dropFirst()) : raw
        guard !normalized.isEmpty else { return nil }
        return normalized + suffix
    }

    private static func transact(_ account: String, directory: URL, edit: (inout ActivityBinding?) throws -> Void)
        throws
    {
        guard let group = accessGroup(from: Bundle.main.object(forInfoDictionaryKey: "LifeActivityKeyGroup") as? String)
        else { throw ActivityFailure.unavailable }
        let fd = open(
            directory.appending(path: "activity-key.lock").path, O_CREAT | O_RDWR | O_CLOEXEC | O_NOFOLLOW, 0o600)
        guard fd >= 0 else { throw ActivityFailure.unavailable }
        defer { close(fd) }
        // Never let another holder stall the app indefinitely.
        let deadline = ContinuousClock.now.advanced(by: .milliseconds(100))
        while flock(fd, LOCK_EX | LOCK_NB) != 0 {
            guard errno == EWOULDBLOCK, ContinuousClock.now < deadline else { throw ActivityFailure.unavailable }
            usleep(1_000)
        }
        let query: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword, kSecAttrAccessGroup as String: group,
            kSecAttrService as String: "live-activity", kSecAttrAccount as String: account,
        ]
        var search = query
        search[kSecReturnData as String] = true
        var item: CFTypeRef?
        let status = SecItemCopyMatching(search as CFDictionary, &item)
        var held: ActivityBinding?
        if status == errSecSuccess, let bytes = item as? Data {
            held = try JSONDecoder().decode(ActivityBinding.self, from: bytes)
        } else if status != errSecItemNotFound {
            throw ActivityFailure.unavailable
        }
        let original = held
        try edit(&held)
        try ActivityDrawingCopy(directory: directory).follow(held, account: account) {
            guard let held, held != original else { return }
            let fields: [String: Any] = [
                kSecValueData as String: try JSONEncoder().encode(held),
                kSecAttrAccessible as String: kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly,
            ]
            let saved =
                status == errSecItemNotFound
                ? SecItemAdd(query.merging(fields) { $1 } as CFDictionary, nil)
                : SecItemUpdate(query as CFDictionary, fields as CFDictionary)
            guard saved == errSecSuccess else { throw ActivityFailure.unavailable }
        }
    }
}
