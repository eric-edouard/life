import Foundation
import LifeWire
import MacLink

/// Result of starting or confirming host backup custody on the phone.
public enum HostBackupCustodyResult: Equatable, Sendable {
    /// Key was saved locally (verified by read-back) and confirmed cleared on the host.
    case confirmed(keyId: String)
    /// Key was saved locally (verified by read-back), but host confirmation failed or was lost.
    /// Caller may retry `confirmSavedKey(keyId:...)` or finish confirmation on the computer.
    case savedLocallyNeedsConfirmation(keyId: String, reason: String)
    /// Backup did not start or the key could not be stored locally; host recovery stays intact.
    case failed(String)
}

/// Phone-only host backup custody: enforces pairing generation before storage and before acknowledgment,
/// exact read-back via `BackupKeys.keep`, key-ID-verified `POST /backup/key-saved`, and bounded lost-response
/// reconciliation via `GET /backup`.
@preconcurrency
@MainActor
public enum HostBackupCustody {
    /// Keeps the computer's recovery key by itself, and says so only once it reads back. Anything that fails is asked
    /// again the next time the app comes forward: the computer tells it until this phone confirms.
    public static func keepRecoveryKey(
        place: String,
        currentGeneration: () -> Int?,
        api: any BackupCustodyLifeAPI,
        keepKey: (_ key: String, _ place: String) -> Bool
    ) async {
        guard let generation = currentGeneration() else { return }
        do {
            guard let key = try await api.askForRecoveryKey(), !key.isEmpty,
                currentGeneration() == generation, keepKey(key, place), currentGeneration() == generation
            else { return }
            try await api.saidBackupKeyKept(keyId: BackupKeys.id(of: key))
        } catch {
            return
        }
    }

    public static func startAndKeep(
        in folder: HostBackup.Folder,
        deviceName: String,
        canKeepOnDevice: Bool,
        currentGeneration: () -> Int?,
        api: any BackupCustodyLifeAPI,
        keepKey: (_ key: String, _ place: String) -> Bool
    ) async -> HostBackupCustodyResult {
        guard canKeepOnDevice else {
            return .failed("Backup keys can only be saved on your iPhone.")
        }
        guard let startGeneration = currentGeneration() else {
            return .failed("This \(deviceName) is not paired with a computer.")
        }
        let key: String
        do {
            key = try await api.startHostBackup(folder.path)
        } catch {
            return .failed(MCPError.of(error).reason)
        }
        guard !key.isEmpty else {
            return .failed("Your computer did not return a backup key. Save it on your computer.")
        }
        guard currentGeneration() == startGeneration else {
            return .failed("This \(deviceName) is paired with another computer now. Try again.")
        }
        guard keepKey(key, folder.name) else {
            return .failed(
                "Your backup is on, but this \(deviceName) couldn’t keep its key. Try again, or save it on your computer."
            )
        }
        let keyId = BackupKeys.id(of: key)
        return await confirmSavedKey(
            keyId: keyId,
            expectedGeneration: startGeneration,
            deviceName: deviceName,
            canKeepOnDevice: canKeepOnDevice,
            currentGeneration: currentGeneration,
            api: api)
    }

    /// Confirms an already locally-saved `keyId` with the host. Re-reads `GET /backup` on a lost response
    /// and retries confirmation once if still pending under the same pairing generation.
    public static func confirmSavedKey(
        keyId: String,
        expectedGeneration: Int?,
        deviceName: String,
        canKeepOnDevice: Bool,
        currentGeneration: () -> Int?,
        api: any BackupCustodyLifeAPI
    ) async -> HostBackupCustodyResult {
        guard canKeepOnDevice else {
            return .failed("Backup keys can only be saved on your iPhone.")
        }
        guard BackupKeys.isValidID(keyId) else {
            return .savedLocallyNeedsConfirmation(
                keyId: keyId,
                reason: "Your key is saved on this \(deviceName), but confirmation failed. Confirm it on your computer."
            )
        }
        guard let expectedGeneration, currentGeneration() == expectedGeneration else {
            return .savedLocallyNeedsConfirmation(
                keyId: keyId,
                reason:
                    "Your key is saved on this \(deviceName), but the pairing changed before your computer confirmed it. Confirm it on your computer."
            )
        }
        do {
            try await api.saidBackupKeyKept(keyId: keyId)
            return .confirmed(keyId: keyId)
        } catch let error as MCPError {
            // Deterministic server refusal (e.g. 409 mismatch): fail closed without treating as cleared.
            if case .failed(let reason) = error {
                return .savedLocallyNeedsConfirmation(
                    keyId: keyId,
                    reason:
                        "Your key is saved on this \(deviceName), but your computer couldn’t confirm it (\(reason)). Try again, or confirm it on your computer."
                )
            }
            return await reconcileLostAck(
                keyId: keyId, expectedGeneration: expectedGeneration, deviceName: deviceName,
                currentGeneration: currentGeneration, api: api, firstError: error)
        } catch {
            return await reconcileLostAck(
                keyId: keyId, expectedGeneration: expectedGeneration, deviceName: deviceName,
                currentGeneration: currentGeneration, api: api, firstError: error)
        }
    }

    private static func reconcileLostAck(
        keyId: String,
        expectedGeneration: Int,
        deviceName: String,
        currentGeneration: () -> Int?,
        api: any BackupCustodyLifeAPI,
        firstError: any Error
    ) async -> HostBackupCustodyResult {
        guard currentGeneration() == expectedGeneration else {
            return .savedLocallyNeedsConfirmation(
                keyId: keyId,
                reason:
                    "Your key is saved on this \(deviceName), but the pairing changed before your computer confirmed it. Confirm it on your computer."
            )
        }
        let status: HostBackup
        do {
            status = try await api.readHostBackup()
        } catch {
            return .savedLocallyNeedsConfirmation(
                keyId: keyId,
                reason:
                    "Your key is saved on this \(deviceName), but your computer didn’t answer (\(MCPError.of(firstError).reason)). Retry confirmation, or confirm it on your computer."
            )
        }
        guard currentGeneration() == expectedGeneration else {
            return .savedLocallyNeedsConfirmation(
                keyId: keyId,
                reason:
                    "Your key is saved on this \(deviceName), but the pairing changed before your computer confirmed it. Confirm it on your computer."
            )
        }
        if !status.isKeyUnsaved {
            return .confirmed(keyId: keyId)
        }
        // Still pending on the host: retry confirmation once for the same key.
        do {
            try await api.saidBackupKeyKept(keyId: keyId)
            return .confirmed(keyId: keyId)
        } catch {
            return .savedLocallyNeedsConfirmation(
                keyId: keyId,
                reason:
                    "Your key is saved on this \(deviceName), but your computer still needs confirmation (\(MCPError.of(error).reason)). Retry confirmation, or confirm it on your computer."
            )
        }
    }
}
