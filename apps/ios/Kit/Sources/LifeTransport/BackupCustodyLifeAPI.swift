import LifeWire

/// Host backup setup and recovery-key custody endpoints over the Mac link.
public protocol BackupCustodyLifeAPI: Sendable {
    /// The computer's backup and the cloud folders it could go in (`GET /backup`), over the Mac link only.
    func readHostBackup() async throws -> HostBackup
    /// Starts it in one of them and answers its key, the same one until this phone says it has it (`POST /backup/start`).
    func startHostBackup(_ folder: String) async throws -> String
    /// This phone keeps the key: the computer clears it only if `keyId` matches the pending key (`POST /backup/key-saved`).
    func saidBackupKeyKept(keyId: String) async throws
    /// The computer's recovery key, until this phone says it has it: nil after, or when there is none (`POST /recovery-key`).
    func askForRecoveryKey() async throws -> String?
}
