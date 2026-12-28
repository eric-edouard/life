import LifeTransport
import LifeWire
import MacLink

extension LifeStore {
    /// The computer's backup and where it could go, nil when it can't be asked from here (`GET /backup`).
    func readHostBackup() async -> HostBackup? {
        guard whyOutOfReach == nil else { return nil }
        // Any refusal has one answer: the computer's own window does it.
        do { return try await api.readHostBackup() } catch { return nil }
    }

    /// Starts the computer's backup in `folder` and keeps its key in his Keychain; why not, when it didn't end so. The
    /// computer goes on showing a key this phone couldn't keep.
    func keepHostBackup(in folder: HostBackup.Folder) async -> String? {
        if let why = whyOutOfReach { return why }
        let life = pairedLife
        do {
            let key = try await api.startHostBackup(folder.path)
            guard life?.generation == pairedLife?.generation else {
                return "This \(DestinationCopy.device) is paired with another computer now. Try again."
            }
            guard BackupKeys().keep(key, place: folder.name) else {
                return
                    "Your backup is on, but this \(DestinationCopy.device) couldn’t keep its key. Try again, or save it on your computer."
            }
        } catch {
            return MCPError.of(error).reason
        }
        // Not heard: the computer only shows the key once more.
        do { try await api.saidBackupKeyKept() } catch { _ = report(error) }
        return nil
    }
}
