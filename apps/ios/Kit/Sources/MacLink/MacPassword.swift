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
    private let faces: @Sendable () -> Data?
    /// Grows at each unpairing or pairing (`sweep`): a password sent before it is never kept after it.
    private var sweeps = 0
    private var cleanupPending = false

    @preconcurrency public init(
        items: any SavedLoginItems = SystemSavedLoginItems(),
        hasBiometry: @escaping () -> Bool = {
            LAContext().canEvaluatePolicy(.deviceOwnerAuthenticationWithBiometrics, error: nil)
        },
        authenticate: @escaping @Sendable (String) async -> Bool = MacPassword.deviceOwner,
        faces: @escaping @Sendable () -> Data? = MacPassword.enrolledFaces
    ) {
        (self.items, self.hasBiometry, self.authenticate, self.faces) = (items, hasBiometry, authenticate, faces)
    }

    /// Which faces or fingers are enrolled, as iOS's own digest: it changes with them. Nil when iOS won't say, as in a
    /// lockout.
    nonisolated public static func enrolledFaces() -> Data? {
        let context = LAContext()
        guard context.canEvaluatePolicy(.deviceOwnerAuthenticationWithBiometrics, error: nil) else { return nil }
        return context.domainState.biometry.stateHash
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
    public func presence(for link: String) -> Bool? { cleanupPending ? false : links()?.contains(link) }

    /// Off-main metadata query for `VaultSummary` and pages: checks `cleanupPending` on `@MainActor`, then queries
    /// attributes off the main thread with `interactionNotAllowed = true`.
    public func readPresence(for link: String) async -> Bool? {
        if cleanupPending { return false }
        let accounts = await Self.readLinksOffMain(items)
        if cleanupPending { return false }
        return accounts?.contains(link)
    }

    public func isKept(for link: String) -> Bool { presence(for: link) == true }

    /// A blocked metadata read says nothing about whether an already saved password was removed.
    public func isMissing(for link: String) -> Bool { presence(for: link) == false }

    /// His tap on Run once. `typed` is what he just typed, nil for the kept one. Face ID comes first every time; `send`
    /// hands the password to the computer once. It is kept only on `accepted`, and a `refused` one is forgotten. When
    /// `send` throws, nothing changes: a typed one is dropped.
    public func approve(
        typed: String?, link: String, reason: String, keepTyped: Bool = true, send: (String) async throws -> Verdict
    ) async rethrows -> Approval {
        let pairing = sweeps
        let password: String
        if let typed {
            guard await authenticate(reason) else { return .notSent }
            password = typed
        } else {
            guard case .read(let kept) = await kept(for: link, reason: reason) else { return .notSent }
            password = kept
        }
        let verdict = try await send(password)
        switch verdict {
        case .accepted: if keepTyped, typed != nil, pairing == sweeps { _ = keep(password, for: link) }
        case .refused: forget(link)
        case .notAsked: break
        }
        return .sent(verdict)
    }

    /// The kept password behind Face ID, on a fresh context.
    public func kept(for link: String, reason: String) async -> Kept {
        guard !cleanupPending else { return .gone }
        return await Self.read(items, link: link, reason: reason, faces: faces)
    }

    @discardableResult public func forget(_ link: String) -> Bool {
        let status = items.delete(Self.query(link))
        guard status == errSecSuccess || status == errSecItemNotFound else { return false }
        sweeps += 1
        return true
    }

    /// Unpaired, or paired with another computer: every password not named by `link` goes.
    @discardableResult public func sweep(keeping link: String?) -> Bool {
        sweeps += 1
        guard let link else {
            // Forget covers this service alone, including items whose metadata is unavailable.
            let status = items.delete([
                kSecClass as String: kSecClassGenericPassword, kSecAttrService as String: Self.service,
            ])
            cleanupPending = status != errSecSuccess && status != errSecItemNotFound
            return !cleanupPending
        }
        guard let accounts = links() else { return false }
        var removed = true
        for kept in accounts where kept != link {
            if !forget(kept) { removed = false }
        }
        return removed
    }

    /// Replaces what is kept for `link`. False where it couldn't be kept behind Face ID.
    public func keep(_ password: String, for link: String) -> Bool {
        guard !cleanupPending, hasBiometry(), let item = Self.newItem(link, password: password, faces: faces()) else {
            return false
        }
        forget(link)
        return items.add(item) == errSecSuccess
    }

    private func links() -> [String]? {
        Self.readLinks(items)
    }

    @concurrent nonisolated private static func readLinksOffMain(_ items: any SavedLoginItems) async -> [String]? {
        readLinks(items)
    }

    nonisolated private static func readLinks(_ items: any SavedLoginItems) -> [String]? {
        let (status, result) = items.copyMatching(Self.listQuery)
        if status == errSecItemNotFound { return [] }
        guard status == errSecSuccess, let rows = result as? [[String: Any]] else { return nil }
        return rows.compactMap { $0[kSecAttrAccount as String] as? String }
    }

    /// Off the main thread: the read waits on Face ID, on a fresh context each time. One that Face ID re-enrolled left
    /// unreadable is removed, so he types it again. Apple doesn't say `errSecAuthFailed` means only that, so on it the
    /// item goes only when the enrolled faces differ from those it was kept with; else it was a failed look.
    @concurrent nonisolated private static func read(
        _ items: any SavedLoginItems, link: String, reason: String, faces: @Sendable () -> Data?
    ) async -> Kept {
        let context = LAContext()
        context.localizedReason = reason
        let query = query(link).merging([
            kSecReturnData as String: true, kSecUseAuthenticationContext as String: context,
        ]) { $1 }
        let (status, result) = items.copyMatching(query)
        if status == errSecAuthFailed, !isEnrolledAnew(items, link: link, faces: faces()) { return .cancelled }
        if status == errSecItemNotFound || status == errSecAuthFailed { _ = items.delete(Self.query(link)) }
        switch status {
        case errSecSuccess:
            guard let data = result as? Data, let password = String(bytes: data, encoding: .utf8) else { return .gone }
            return .read(password)
        case errSecItemNotFound, errSecAuthFailed: return .gone
        default: return .cancelled
        }
    }

    nonisolated private static func isEnrolledAnew(
        _ items: any SavedLoginItems, link: String, faces: Data?
    ) -> Bool {
        let rows = items.copyMatching(listQuery).1 as? [[String: Any]] ?? []
        let kept = rows.first { $0[kSecAttrAccount as String] as? String == link }
        guard let faces, let then = kept?[kSecAttrGeneric as String] as? Data else { return false }
        return then != faces
    }

    // MARK: Queries

    nonisolated static func query(_ link: String) -> [String: Any] {
        [
            kSecClass as String: kSecClassGenericPassword, kSecAttrService as String: service,
            kSecAttrAccount as String: link,
        ]
    }

    nonisolated static var listQuery: [String: Any] {
        // Pairing refresh and status reads run at launch. Only an explicit password read can prompt.
        let context = LAContext()
        context.interactionNotAllowed = true
        return [
            kSecUseAuthenticationContext as String: context,
            kSecClass as String: kSecClassGenericPassword, kSecAttrService as String: service,
            kSecMatchLimit as String: kSecMatchLimitAll, kSecReturnAttributes as String: true,
        ]
    }

    /// Nil when the access control can't be made: never an item without it.
    nonisolated static func newItem(_ link: String, password: String, faces: Data?) -> [String: Any]? {
        guard
            let access = SecAccessControlCreateWithFlags(
                nil, kSecAttrAccessibleWhenPasscodeSetThisDeviceOnly, .biometryCurrentSet, nil)
        else { return nil }
        return query(link).merging(
            [
                kSecValueData as String: Data(password.utf8), kSecAttrAccessControl as String: access,
                kSecAttrSynchronizable as String: false,
            ].merging(faces.map { [kSecAttrGeneric as String: $0] } ?? [:]) { $1 }
        ) { $1 }
    }
}
