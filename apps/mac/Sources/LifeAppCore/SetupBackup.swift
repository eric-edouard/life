import Foundation
import LifeAppWire

extension Setup {
    public var backupAnswer: String { folders.isEmpty ? "Skip for now" : "Back up here" }
    public func submitBackup() async {
        guard !startingBackup else { return }
        if folders.isEmpty { advance() } else { await startBackup() }
    }

    // MARK: - Step 8: the copy

    /// The cloud folders this Mac already has (`life backup folders`), the first one picked.
    public func readFolders(report: Bool = true) async {
        guard !checkingFolders, !startingBackup else { return }
        checkingFolders = true
        defer { checkingFolders = false }
        let end = report ? host.progress.start(.folders, at: .backup) : nil
        let found = await readAnswer(["backup", "folders"], as: [CloudFolder].self, operation: .backupFolders)
        end?(found == nil ? .failed : .ok)
        checkedFolders = true
        folders = found ?? []
        folder = folders.first { $0.path == folder?.path } ?? folders.first
        backupWhy =
            found == nil ? "Life couldn’t check your cloud folders. Allow access if macOS asks, then try again." : nil
    }

    /// Drive may appear after the page opens. Stop when a destination appears or the page goes away.
    public func discoverFolders() async {
        await readFolders()
        while folders.isEmpty && step == .backup && !Task.isCancelled {
            do { try await Task.sleep(for: .seconds(5)) } catch { return }
            await readFolders(report: false)
        }
    }

    /// "Back up here": the helper mints the key and prints it once; that key is the page's whole body until he saved it.
    public func startBackup() async {
        guard !startingBackup, !checkingFolders, let folder else { return }
        startingBackup = true
        backupWhy = nil
        let targetPath = folder.path
        let task = Task { @MainActor [weak self] in
            guard let self else { return }
            let made = await self.host.run(["backup", "start", targetPath])
            guard !Task.isCancelled else { return }
            self.startingBackup = false
            self.backupTask = nil
            guard made.code == 0 else {
                self.backupWhy = "Life couldn’t make a backup here. Check folder access or choose another drive."
                return
            }
            self.backupWhy = nil
            self.backupKey = made.out.trimmed
            await self.readSettings(refreshVoice: false)
            await self.refreshVoiceConfiguration()
        }
        backupTask = task
        await task.value
    }

    /// Cancels an in-flight backup initialization so a stalled cloud mount never traps BackupStep.
    public func cancelBackup() {
        guard startingBackup else { return }
        backupTask?.cancel()
        backupTask = nil
        startingBackup = false
        backupWhy = "Backup setup was cancelled."
    }

    /// "I saved it": the key leaves the page, and the next step comes (or closing if backup was the last step).
    public func savedKey() {
        guard backupKey != nil else { return }
        // Clearing the key removes Backup from the live steps. Move from Backup while it is still shown.
        advance()
        backupKey = nil
    }

    /// A folder tapped: where the copy would go.
    public func select(folder picked: CloudFolder) { folder = picked }

    /// The cloud a copy would go to, by the folder's first name: what may never read his key.
    public var provider: String {
        guard let folder else { return "Life" }
        return folder.name.components(separatedBy: " ").first ?? "Life"
    }

}
