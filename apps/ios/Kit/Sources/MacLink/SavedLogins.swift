import Foundation
import LocalAuthentication
import Security

/// The Keychain calls `SavedLogins` makes, so tests run with a fake store and no Keychain.
public protocol SavedLoginItems: Sendable {
    func add(_ item: [String: Any]) -> OSStatus
    func update(_ query: [String: Any], with changes: [String: Any]) -> OSStatus
    func delete(_ query: [String: Any]) -> OSStatus
    func copyMatching(_ query: [String: Any]) -> (OSStatus, AnyObject?)
}

/// The phone's own Keychain.
public struct SystemSavedLoginItems: SavedLoginItems {
    public init() {}
    public func add(_ item: [String: Any]) -> OSStatus { SecItemAdd(item as CFDictionary, nil) }
    public func update(_ query: [String: Any], with changes: [String: Any]) -> OSStatus {
        SecItemUpdate(query as CFDictionary, changes as CFDictionary)
    }
    public func delete(_ query: [String: Any]) -> OSStatus { SecItemDelete(query as CFDictionary) }
    public func copyMatching(_ query: [String: Any]) -> (OSStatus, AnyObject?) {
        var result: CFTypeRef?
        let status = SecItemCopyMatching(query as CFDictionary, &result)
        return (status, result)
    }
}

/// One login saved on this phone: its site and account. Never its password.
public struct SavedLogin: Identifiable, Hashable, Sendable {
    public let origin: SavedLogins.Origin
    public let account: String
    /// The Keychain's own handle on the item, so a read, update or delete reaches this one item alone.
    public let ref: Data
    /// When its password last changed, if known: he typed it here, or its password app said.
    public let changedAt: Date?

    public var id: String { "\(origin.text)|\(account)" }
    public var buttonLabel: String { "Sign in with saved login · \(account)" }

    public init(origin: SavedLogins.Origin, account: String, ref: Data, changedAt: Date? = nil) {
        (self.origin, self.account, self.ref, self.changedAt) = (origin, account, ref, changedAt)
    }
}

/// Website logins in his phone's Keychain (Vault 3b, his word of 19 Dec 2026): one `kSecClassInternetPassword` per
/// login, this device only, behind Face ID or the passcode on every read. Listing reads attributes only. A login he
/// typed on a sign-in card waits here as one pending save until he taps Save on the toast, a failure, Start over, or a
/// deadline drops it.
@preconcurrency @MainActor public final class SavedLogins {
    /// An https origin as WHATWG compares them: lowercased host, trailing dot dropped, 443 the same as no port.
    public struct Origin: Hashable, Sendable {
        public let host: String
        /// Only a non-default port.
        public let port: Int?

        public init?(_ url: URL?) {
            guard let url, url.scheme?.lowercased() == "https", let host = url.host(percentEncoded: false) else {
                return nil
            }
            self.init(host: host, port: url.port)
        }

        init?(host: String, port: Int?) {
            var host = host.lowercased()
            if host.hasPrefix("["), host.hasSuffix("]"), host.count > 2 {
                host = String(host.dropFirst().dropLast())
            }
            if host.hasSuffix(".") { host.removeLast() }
            guard !host.isEmpty else { return nil }
            self.host = host
            self.port = port == 443 || port == 0 ? nil : port
        }

        /// As he reads it: the host (bracketed for IPv6), with its port when not the default.
        public var text: String {
            let formatted = host.contains(":") ? "[\(host)]" : host
            return port.map { "\(formatted):\($0)" } ?? formatted
        }
    }

    /// A login he typed and sent, kept only until he answers the toast.
    public struct Typed: Sendable {
        public let ref: String
        public let url: URL?
        public let account: String?
        public let password: String

        public init(ref: String, url: URL?, account: String?, password: String) {
            (self.ref, self.url, self.account, self.password) = (ref, url, account, password)
        }
    }

    /// What the toast after a typed sign-in offers: nil action when nothing can be saved.
    public struct Offer: Equatable, Sendable {
        public enum Action: Equatable, Sendable { case save, update }
        public let site: String
        public let action: Action?
    }

    private struct Pending {
        let ref: String
        let origin: Origin
        /// Nil with no passcode or no account: nothing secret is kept.
        let login: (account: String, password: String)?
        var deadline: Date
    }

    /// The longest a typed password waits in memory, through any code step.
    public static let keptFor: TimeInterval = 600
    /// The toast's own time: past it the store drops the pending save.
    public static let offeredFor: TimeInterval = 8

    nonisolated private let items: any SavedLoginItems
    private let hasPasscode: () -> Bool
    private var pending: Pending?

    public init(
        items: any SavedLoginItems = SystemSavedLoginItems(),
        hasPasscode: @escaping () -> Bool = { SavedLogins.deviceHasPasscode() }
    ) {
        (self.items, self.hasPasscode) = (items, hasPasscode)
    }

    /// False only on the system's own "none set": another error proves nothing missing, and the Keychain still refuses
    /// an item without a passcode.
    nonisolated public static func deviceHasPasscode() -> Bool {
        var error: NSError?
        if LAContext().canEvaluatePolicy(.deviceOwnerAuthentication, error: &error) { return true }
        return (error as? LAError)?.code != .passcodeNotSet
    }

    /// Off-main passcode check for summary/page state so `LAContext` never blocks the main thread.
    @concurrent nonisolated public static func readDeviceHasPasscode() async -> Bool {
        deviceHasPasscode()
    }

    // MARK: Pending save

    /// Every sign-in call, whatever its source, starts here: any pending save goes. A login he typed is then kept, and
    /// the deadline to drop it at returned. `typed` is nil for a 1Password or saved fill.
    @discardableResult
    public func startSignIn(_ typed: Typed?, now: Date) -> Date? {
        pending = nil
        guard let typed, let origin = Origin(typed.url) else { return nil }
        let account = typed.account?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        let canSave = !account.isEmpty && !typed.password.isEmpty && hasPasscode()
        let deadline = now.addingTimeInterval(Self.keptFor)
        pending = Pending(
            ref: typed.ref, origin: origin, login: canSave ? (account, typed.password) : nil, deadline: deadline)
        return deadline
    }

    /// Signed in on card `ref`: the toast's offer, if he typed this sign-in. The pending save now lasts the toast's time.
    public func offer(ref: String, now: Date) -> Offer? {
        dropExpired(now: now)
        guard var kept = pending, kept.ref == ref else { return nil }
        kept.deadline = min(kept.deadline, now.addingTimeInterval(Self.offeredFor))
        pending = kept
        guard let login = kept.login else { return Offer(site: kept.origin.text, action: nil) }
        let exists = list().contains { $0.origin == kept.origin && $0.account == login.account }
        return Offer(site: kept.origin.text, action: exists ? .update : .save)
    }

    /// A failure, a refusal or Start over.
    public func drop() { pending = nil }

    /// Its deadline passed.
    public func dropExpired(now: Date) {
        if let kept = pending, now >= kept.deadline { pending = nil }
    }

    public var hasPending: Bool { pending != nil }

    /// His tap on Save or Update: takes the pending save, then adds it or replaces the password of the one already
    /// there (Update asks Face ID). False when nothing was pending for card `ref` (a later sign-in's login is never saved
    /// from an earlier toast) or the Keychain refused.
    public func savePending(ref: String, reason: String, now: Date) async -> Bool {
        dropExpired(now: now)
        guard let kept = pending, kept.ref == ref, let login = kept.login else { return false }
        pending = nil
        let existing = list().first { $0.origin == kept.origin && $0.account == login.account }
        return await Self.write(
            items, origin: kept.origin, account: login.account, password: login.password, changedAt: now,
            replacing: existing?.ref, reason: reason)
    }

    /// Off the main thread: an update waits on Face ID. Returns the raw Keychain OSStatus so callers can stop on cancel.
    @concurrent nonisolated private static func writeStatus(
        _ items: any SavedLoginItems, origin: Origin, account: String, password: String, changedAt: Date?,
        replacing ref: Data?, reason: String, context: LAContext? = nil
    ) async -> OSStatus {
        if let ref {
            return items.update(
                itemQuery(ref, reason: reason, context: context),
                with: [
                    kSecValueData as String: Data(password.utf8),
                    kSecAttrComment as String: comment(changedAt),
                ])
        }
        guard let item = newItem(origin, account: account, password: password, changedAt: changedAt) else {
            return errSecParam
        }
        return items.add(item)
    }

    @concurrent nonisolated private static func write(
        _ items: any SavedLoginItems, origin: Origin, account: String, password: String, changedAt: Date?,
        replacing ref: Data?, reason: String
    ) async -> Bool {
        await writeStatus(
            items, origin: origin, account: account, password: password, changedAt: changedAt, replacing: ref,
            reason: reason) == errSecSuccess
    }

    // MARK: Items

    /// Every saved login, from attributes alone: no Face ID.
    public func list() -> [SavedLogin] { available() ?? [] }

    /// Off-main metadata query for `VaultSummary` and pages: attributes alone, never prompts Face ID.
    @concurrent nonisolated public func readAvailableMetadata(requireComplete: Bool = false) async -> [SavedLogin]? {
        Self.parseAvailable(items, requireComplete: requireComplete)
    }

    public func available(requireComplete: Bool = false) -> [SavedLogin]? {
        Self.parseAvailable(items, requireComplete: requireComplete)
    }

    nonisolated private static func parseAvailable(
        _ items: any SavedLoginItems, requireComplete: Bool
    ) -> [SavedLogin]? {
        let (status, result) = items.copyMatching(Self.listQuery)
        if status == errSecItemNotFound { return [] }
        guard status == errSecSuccess, let rows = result as? [[String: Any]] else { return nil }
        let parsed: [SavedLogin] = rows.compactMap { row in
            guard (row[kSecAttrProtocol as String] as? String) == (kSecAttrProtocolHTTPS as String),
                let server = row[kSecAttrServer as String] as? String,
                let account = row[kSecAttrAccount as String] as? String,
                let ref = row[kSecValuePersistentRef as String] as? Data,
                let origin = Origin(host: server, port: row[kSecAttrPort as String] as? Int)
            else { return nil }
            return SavedLogin(
                origin: origin, account: account, ref: ref,
                changedAt: (row[kSecAttrComment as String] as? String).flatMap(TimeInterval.init)
                    .map(Date.init(timeIntervalSince1970:)))
        }
        .sorted { ($0.origin.text, $0.account) < ($1.origin.text, $1.account) }
        guard !requireComplete || (parsed.count == rows.count && Set(parsed.map(\.ref)).count == parsed.count)
        else { return nil }
        return parsed
    }

    /// Saved logins for exactly this origin: no subdomain, no parent, https only.
    public func matching(_ url: URL?) -> [SavedLogin] {
        guard let origin = Origin(url) else { return [] }
        return list().filter { $0.origin == origin }
    }

    /// One login's password, after Face ID or the passcode; nil if he cancels.
    public func password(for login: SavedLogin, reason: String, context: LAContext? = nil) async -> String? {
        if let context { return Self.read(items, ref: login.ref, reason: reason, context: context) }
        return await Self.promptAndRead(items, ref: login.ref, reason: reason)
    }

    /// Off the main thread: the read waits on Face ID.
    @concurrent nonisolated private static func promptAndRead(
        _ items: any SavedLoginItems, ref: Data, reason: String
    ) async -> String? {
        read(items, ref: ref, reason: reason, context: nil)
    }

    nonisolated private static func read(
        _ items: any SavedLoginItems, ref: Data, reason: String, context: LAContext?
    ) -> String? {
        let query = itemQuery(ref, reason: reason, context: context).merging([kSecReturnData as String: true]) { $1 }
        let (status, result) = items.copyMatching(query)
        guard status == errSecSuccess, let data = result as? Data else { return nil }
        return String(bytes: data, encoding: .utf8)
    }

    /// Recheck the reviewed value immediately before replacing it. An insert can never update a duplicate.
    public func saveFromSync(
        _ login: ImportCandidate, replacing old: (ref: Data, password: String)?, context: LAContext
    ) -> Bool {
        guard hasPasscode(), let held = available(requireComplete: true) else { return false }
        let matches = held.filter { $0.origin == login.origin && $0.account == login.account }
        if let old {
            guard matches.map(\.ref) == [old.ref] else { return false }
            let query = Self.itemQuery(old.ref, reason: context.localizedReason, context: context)
            let (status, data) = items.copyMatching(query.merging([kSecReturnData as String: true]) { $1 })
            guard status == errSecSuccess, data as? Data == Data(old.password.utf8) else { return false }
            return items.update(
                query,
                with: [
                    kSecValueData as String: Data(login.password.utf8), kSecAttrComment as String: Self.comment(nil),
                ]) == errSecSuccess
        }
        guard matches.isEmpty,
            let item = Self.newItem(login.origin, account: login.account, password: login.password, changedAt: nil)
        else { return false }
        return items.add(item) == errSecSuccess
    }

    @discardableResult
    public func delete(_ login: SavedLogin) -> Bool {
        items.delete([kSecClass as String: kSecClassInternetPassword, kSecValuePersistentRef as String: login.ref])
            == errSecSuccess
    }

    /// Saves a bounded batch of validated imported logins into this device's Keychain. A login already saved here stays,
    /// unless the imported password is known to be newer (`ImportCandidate.isNewer`).
    /// Shares one `LAContext` across updates in the batch so Face ID prompts at most once, and stops immediately
    /// on user cancel / auth failure without prompting for remaining items.
    /// `settled` hears each login that is now held here, written or already there.
    public func importBatch(
        _ candidates: [ImportCandidate], reason: String, settled: (ImportCandidate) -> Void = { _ in }
    ) async -> ImportBatchResult {
        guard hasPasscode() else {
            return ImportBatchResult(
                saved: 0, updated: 0, skipped: 0, failed: candidates.count, refusal: .noPasscode)
        }
        // An unreadable Keychain is not an empty one: nothing is added over what it may hold.
        guard let held = available() else {
            return ImportBatchResult(saved: 0, updated: 0, skipped: 0, failed: candidates.count)
        }
        let existingById = Dictionary(held.map { ($0.id, $0) }, uniquingKeysWith: { first, _ in first })
        let batchContext = LAContext()
        batchContext.localizedReason = reason
        var seen = Set<String>()
        var (saved, updated, skipped, failed) = (0, 0, 0, 0)
        var refusal: VaultRefusal?

        for (index, candidate) in candidates.enumerated() {
            let existing = existingById[candidate.id]
            guard seen.insert(candidate.id).inserted,
                existing.map({ candidate.isNewer(than: $0.changedAt) }) ?? true
            else {
                skipped += 1
                settled(candidate)
                continue
            }
            let status = await Self.writeStatus(
                items, origin: candidate.origin, account: candidate.account, password: candidate.password,
                changedAt: candidate.changedAt, replacing: existing?.ref, reason: reason, context: batchContext)
            if status == errSecSuccess {
                if existing == nil { saved += 1 } else { updated += 1 }
                settled(candidate)
            } else if Self.isAuthStop(status) {
                failed += candidates.count - index
                if status == errSecUserCanceled { refusal = .cancelled }
                break
            } else {
                failed += 1
            }
        }
        return ImportBatchResult(saved: saved, updated: updated, skipped: skipped, failed: failed, refusal: refusal)
    }

    private static func isAuthStop(_ status: OSStatus) -> Bool {
        status == errSecUserCanceled || status == errSecAuthFailed || status == errSecInteractionNotAllowed
    }

    // MARK: Queries

    /// Every item of the class (no other code in the app uses it), attributes and handles only.
    nonisolated static var listQuery: [String: Any] {
        // Onboarding and status reads run at launch. Only an explicit password read can prompt.
        let context = LAContext()
        context.interactionNotAllowed = true
        return [
            kSecUseAuthenticationContext as String: context,
            kSecClass as String: kSecClassInternetPassword,
            kSecMatchLimit as String: kSecMatchLimitAll,
            kSecReturnAttributes as String: true,
            kSecReturnPersistentRef as String: true,
        ]
    }

    /// One item by its handle, with the words Face ID shows (or a shared batch `LAContext`).
    nonisolated static func itemQuery(_ ref: Data, reason: String, context: LAContext? = nil) -> [String: Any] {
        let authContext = context ?? LAContext()
        if context == nil { authContext.localizedReason = reason }
        return [
            kSecClass as String: kSecClassInternetPassword,
            kSecValuePersistentRef as String: ref,
            kSecUseAuthenticationContext as String: authContext,
        ]
    }

    /// Nil when the access control can't be made: never an item without it.
    nonisolated static func newItem(_ origin: Origin, account: String, password: String, changedAt: Date?)
        -> [String: Any]?
    {
        guard let access = accessControl() else { return nil }
        var item: [String: Any] = [
            kSecClass as String: kSecClassInternetPassword,
            kSecAttrServer as String: origin.host,
            kSecAttrProtocol as String: kSecAttrProtocolHTTPS,
            kSecAttrAccount as String: account,
            kSecValueData as String: Data(password.utf8),
            kSecAttrComment as String: comment(changedAt),
            kSecAttrAccessControl as String: access,
        ]
        if let port = origin.port { item[kSecAttrPort as String] = port }
        return item
    }

    /// When the password last changed, in the item's comment: the Keychain's own dates say when the item was written.
    nonisolated private static func comment(_ changedAt: Date?) -> String {
        changedAt.map { String($0.timeIntervalSince1970) } ?? ""
    }

    /// Face ID or the passcode on every read; this device only; gone if he removes his passcode.
    nonisolated static func accessControl() -> SecAccessControl? {
        SecAccessControlCreateWithFlags(nil, kSecAttrAccessibleWhenPasscodeSetThisDeviceOnly, .userPresence, nil)
    }
}
