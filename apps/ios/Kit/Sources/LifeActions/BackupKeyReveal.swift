import Foundation
import LifeWire
import MacLink
import Observation

/// Local backup-key reveal state for `BackupKeyRows`: hides revealed keys on scene inactivity or pairing changes,
/// and discards late authentication results after either happens, after a newer tap, or after the view leaves.
@preconcurrency @MainActor @Observable
public final class BackupKeyReveal {
    public struct Shown: Equatable, Sendable {
        public let id: String
        public let key: String

        public init(id: String, key: String) {
            self.id = id
            self.key = key
        }
    }

    public struct Refused: Equatable, Sendable {
        public let id: String
        public let why: String

        public init(id: String, why: String) {
            self.id = id
            self.why = why
        }
    }

    public private(set) var kept: [BackupKeys.Kept] = []
    public private(set) var shown: Shown?
    public private(set) var refused: Refused?

    @ObservationIgnored private var pairing: PairedLife?
    @ObservationIgnored private var isActive = true
    @ObservationIgnored private var attempt: UInt64 = 0
    @ObservationIgnored private var authTask: Task<Void, Never>?

    public init(kept: [BackupKeys.Kept] = []) {
        self.kept = kept
    }

    public func sync(
        pairing: PairedLife?,
        isActive: Bool,
        canKeep: Bool,
        listKeys: () -> [BackupKeys.Kept]
    ) {
        if self.pairing != pairing {
            self.pairing = pairing
            reset()
        }
        self.isActive = isActive
        reload(canKeep: canKeep, listKeys: listKeys)
        if !isActive { hide() }
    }

    public func reload(canKeep: Bool, listKeys: () -> [BackupKeys.Kept]) {
        guard canKeep else {
            kept = []
            reset()
            return
        }
        kept = listKeys()
        if let shown, !kept.contains(where: { $0.id == shown.id }) {
            self.shown = nil
        }
    }

    /// Away from the app or under the app switcher: hide immediately and invalidate any in-flight owner check.
    public func setActive(_ active: Bool) {
        isActive = active
        if !active { hide() }
    }

    /// Pairing changed (re-pair, forget, or new pair): clear revealed/refused state and invalidate any in-flight check.
    public func setPairing(_ pairing: PairedLife?) {
        guard self.pairing != pairing else { return }
        self.pairing = pairing
        reset()
    }

    /// View disappeared or pairing changed: cancel in-flight auth and clear revealed/refused state.
    public func reset() {
        cancelPending()
        shown = nil
        refused = nil
    }

    /// Starts an owner-authenticated reveal for `backup`; returns the task for tests to await.
    @discardableResult
    public func show(
        _ backup: BackupKeys.Kept,
        pairing: PairedLife?,
        isActive: Bool,
        canKeep: Bool,
        biometryName: String,
        deviceName: String,
        authenticate: @escaping @Sendable (String) async -> Bool,
        readKey: @escaping @MainActor (String) -> String?,
        animate: @escaping @MainActor (() -> Void) -> Void = { $0() }
    ) -> Task<Void, Never>? {
        if self.pairing != pairing {
            self.pairing = pairing
            reset()
        }
        self.isActive = isActive
        guard canKeep, isActive else {
            hide()
            return nil
        }
        cancelPending()
        let startedAttempt = attempt
        let startedPairing = pairing
        let task = Task { [weak self] in
            let passed = await authenticate("Show your backup key")
            guard let self,
                !Task.isCancelled,
                self.attempt == startedAttempt,
                self.isActive,
                self.pairing == startedPairing
            else { return }
            self.authTask = nil
            guard passed else {
                self.refused = Refused(
                    id: backup.id,
                    why: "Needs \(biometryName) or this \(deviceName)’s passcode")
                return
            }
            guard let key = readKey(backup.id) else {
                self.refused = Refused(
                    id: backup.id,
                    why: "This \(deviceName) couldn’t read this key. Try again.")
                return
            }
            animate {
                self.shown = Shown(id: backup.id, key: key)
                self.refused = nil
            }
        }
        authTask = task
        return task
    }

    private func hide() {
        cancelPending()
        shown = nil
    }

    private func cancelPending() {
        attempt &+= 1
        authTask?.cancel()
        authTask = nil
    }
}
