import Foundation
import LocalAuthentication
import Security

/// His computer's password on this phone (Vault plan, section 4; Unlock from iPhone reads and keeps the same item): one
/// generic password, this device only, never synced, behind the Face ID enrolled when it was kept
/// (`biometryCurrentSet`), named by the paired computer's link id. It leaves the phone only over the Mac link, on his tap:
/// in `POST /admin/run` (kept once macOS accepted it), or sealed in `POST /unlock/finish` (kept as he typed it). A phone with no Face ID or Touch ID keeps nothing.
@preconcurrency @MainActor public final class MacPassword {
    /// What the computer said of the password it was sent.
    public enum Verdict: Sendable, Equatable { case accepted, refused, notAsked }

    /// What an approval came to: the computer's verdict, or nothing sent.
    public enum Approval: Sendable, Equatable {
        case sent(Verdict)
        /// He cancelled Face ID, or a kept password can no longer be read: nothing was sent.
        case notSent
    }

    /// What a read behind Face ID gave. It holds his password, so it never writes itself out.
    public enum Kept: Sendable, Equatable, CustomStringConvertible, CustomDebugStringConvertible, CustomReflectable {
        case read(String)
        /// He cancelled, or Face ID failed.
        case cancelled
        /// Kept before and unreadable now, so it is removed: the enrolled face changed.
        case gone

        public var description: String {
            switch self {
            case .read: "read(redacted)"
            case .cancelled: "cancelled"
            case .gone: "gone"
            }
        }

        public var debugDescription: String { description }
        public var customMirror: Mirror { Mirror(self, children: [:]) }
    }

    nonisolated static let service = "life.mac-password"

    nonisolated private let items: any SavedLoginItems
    private let hasBiometry: () -> Bool
    private let authenticate: @Sendable (String) async -> Bool
    private let isLockedOut: @Sendable () -> Bool
    /// Grows at each unpairing or pairing (`sweep`): a password sent before it is never kept after it.
    private var sweeps = 0

    @preconcurrency public init(
        items: any SavedLoginItems = SystemSavedLoginItems(),
        hasBiometry: @escaping () -> Bool = {
            LAContext().canEvaluatePolicy(.deviceOwnerAuthenticationWithBiometrics, error: nil)
        },
        authenticate: @escaping @Sendable (String) async -> Bool = MacPassword.deviceOwner,
        isLockedOut: @escaping @Sendable () -> Bool = MacPassword.faceIDIsLockedOut
    ) {
        (self.items, self.hasBiometry, self.authenticate, self.isLockedOut) =
            (items, hasBiometry, authenticate, isLockedOut)
    }

    /// Too many failed looks: Face ID waits for his passcode, and nothing kept behind it is gone.
    nonisolated public static func faceIDIsLockedOut() -> Bool {
        var error: NSError?
        _ = LAContext().canEvaluatePolicy(.deviceOwnerAuthenticationWithBiometrics, error: &error)
        return error?.code == LAError.biometryLockout.rawValue
    }

    /// Face ID, Touch ID or the passcode, on a fresh context.
    @concurrent nonisolated public static func deviceOwner(_ reason: String) async -> Bool {
        do {
            return try await LAContext().evaluatePolicy(.deviceOwnerAuthentication, localizedReason: reason)
        } catch {
            return false
        }
    }

    /// Whether an accepted password can be kept here: only behind Face ID or Touch ID.
    public var canKeep: Bool { hasBiometry() }

    /// Whether this phone keeps the password of the computer with this link id: attributes alone, no Face ID.
    public func isKept(for link: String) -> Bool { links().contains(link) }

    /// His tap on Run once. `typed` is what he just typed, nil for the kept one. Face ID comes first every time; `send`
    /// hands the password to the computer once. It is kept only on `accepted`, and a `refused` one is forgotten. When
    /// `send` throws, nothing changes: a typed one is dropped.
    public func approve(
        typed: String?, link: String, reason: String, send: (String) async throws -> Verdict
    ) async rethrows -> Approval {
        let password: String
        if let typed {
            guard await authenticate(reason) else { return .notSent }
            password = typed
        } else {
            guard case .read(let kept) = await kept(for: link, reason: reason) else { return .notSent }
            password = kept
        }
        let pairing = sweeps
        let verdict = try await send(password)
        switch verdict {
        case .accepted: if typed != nil, pairing == sweeps { _ = keep(password, for: link) }
        case .refused: forget(link)
        case .notAsked: break
        }
        return .sent(verdict)
    }

    /// The kept password behind Face ID, on a fresh context.
    public func kept(for link: String, reason: String) async -> Kept {
        await Self.read(items, link: link, reason: reason, isLockedOut: isLockedOut)
    }

    public func forget(_ link: String) { _ = items.delete(Self.query(link)) }

    /// Unpaired, or paired with another computer: every password not named by `link` goes.
    public func sweep(keeping link: String?) {
        sweeps += 1
        for kept in links() where kept != link { forget(kept) }
    }

    /// Whether this phone keeps any: Saved logins shows its one row.
    public var isKeptAny: Bool { !links().isEmpty }

    /// Replaces what is kept for `link`. False where it couldn't be kept behind Face ID.
    public func keep(_ password: String, for link: String) -> Bool {
        guard hasBiometry(), let item = Self.newItem(link, password: password) else { return false }
        forget(link)
        return items.add(item) == errSecSuccess
    }

    private func links() -> [String] {
        let (status, result) = items.copyMatching(Self.listQuery)
        guard status == errSecSuccess, let rows = result as? [[String: Any]] else { return [] }
        return rows.compactMap { $0[kSecAttrAccount as String] as? String }
    }

    /// Off the main thread: the read waits on Face ID, on a fresh context each time. One that Face ID re-enrolled left
    /// unreadable is removed, so he types it again. iOS says `errSecAuthFailed` for that and for a lockout, which only
    /// the passcode ends: a locked-out read removes nothing.
    @concurrent nonisolated private static func read(
        _ items: any SavedLoginItems, link: String, reason: String, isLockedOut: @Sendable () -> Bool
    ) async -> Kept {
        let context = LAContext()
        context.localizedReason = reason
        let query = query(link).merging([
            kSecReturnData as String: true, kSecUseAuthenticationContext as String: context,
        ]) { $1 }
        let (status, result) = items.copyMatching(query)
        if status == errSecAuthFailed, isLockedOut() { return .cancelled }
        if status == errSecItemNotFound || status == errSecAuthFailed { _ = items.delete(Self.query(link)) }
        switch status {
        case errSecSuccess:
            guard let data = result as? Data, let password = String(bytes: data, encoding: .utf8) else { return .gone }
            return .read(password)
        case errSecItemNotFound, errSecAuthFailed: return .gone
        default: return .cancelled
        }
    }

    // MARK: Queries

    nonisolated static func query(_ link: String) -> [String: Any] {
        [
            kSecClass as String: kSecClassGenericPassword, kSecAttrService as String: service,
            kSecAttrAccount as String: link,
        ]
    }

    nonisolated static var listQuery: [String: Any] {
        [
            kSecClass as String: kSecClassGenericPassword, kSecAttrService as String: service,
            kSecMatchLimit as String: kSecMatchLimitAll, kSecReturnAttributes as String: true,
        ]
    }

    /// Nil when the access control can't be made: never an item without it.
    nonisolated static func newItem(_ link: String, password: String) -> [String: Any]? {
        guard
            let access = SecAccessControlCreateWithFlags(
                nil, kSecAttrAccessibleWhenPasscodeSetThisDeviceOnly, .biometryCurrentSet, nil)
        else { return nil }
        return query(link).merging([
            kSecValueData as String: Data(password.utf8), kSecAttrAccessControl as String: access,
            kSecAttrSynchronizable as String: false,
        ]) { $1 }
    }
}
