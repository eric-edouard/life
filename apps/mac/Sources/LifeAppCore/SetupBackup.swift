import Foundation
import LifeAppWire

extension Setup {
    /// Whether "Back up here" has a folder he picked to go to.
    public var canStartBackup: Bool { folder != nil && !startingBackup && !checkingFolders }

    // MARK: - Step 8: the copy

    /// The cloud folders this Mac already has (`life backup folders`). He picks one: none is picked for him.
    public func readFolders(report: Bool = true) async {
        guard !checkingFolders, !startingBackup else { return }
        checkingFolders = true
        defer { checkingFolders = false }
        let end = report ? host.progress.start(.folders, at: .backup) : nil
        let found = await readAnswer(["backup", "folders"], as: [CloudFolder].self, operation: .backupFolders)
        end?(found == nil ? .failed : .ok)
        checkedFolders = true
        folders = found ?? []
        folder = folders.first { $0.path == folder?.path }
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
    /// Never discards a late successful key after cancel or window close, and never spawns overlapping `backup start` runs.
    public func startBackup() async {
        guard !startingBackup, !checkingFolders else { return }
        if let inFlight = backupInFlightTask {
            backupCancelled = false
            backupWhy = nil
            startingBackup = true
            await inFlight.value
            return
        }
        guard let folder else { return }
        startingBackup = true
        backupCancelled = false
        backupWhy = nil
        let targetPath = folder.path
        let task = Task { @MainActor [weak self] in
            guard let self else { return }
            let made = await self.host.run(["backup", "start", targetPath])
            self.backupInFlightTask = nil
            self.startingBackup = false
            if made.code == 0 {
                self.backupCancelled = false
                self.backupWhy = nil
                self.backupKey = made.out.trimmed
                if self.step != .backup || self.closingState != nil { self.jump(to: .backup) }
                self.onBackupKey?()
                await self.readSettings(refreshVoice: false)
                await self.refreshVoiceConfiguration()
                return
            }
            if self.backupCancelled {
                self.backupCancelled = false
                self.backupWhy = "Backup setup didn’t finish. You can try again."
            } else {
                self.backupWhy = "Life couldn’t make a backup here. Check folder access or choose another drive."
            }
        }
        backupInFlightTask = task
        await task.value
    }

    /// Unblocks the Backup footer if a cloud mount stalls while still preserving any late recovery key on success.
    public func cancelBackup() {
        guard startingBackup else { return }
        backupCancelled = true
        startingBackup = false
        backupWhy =
            "Stopped waiting. Backup setup continues in the background, and Life will show your recovery key if it finishes."
    }

    /// "I saved it": the key leaves the page, and the next step comes (or closing if backup was the last step).
    public func savedKey() {
        guard backupKey != nil else { return }
        // Setup never ends over a key, and Backup counts as answered without one: hold the page while the key goes.
        explicit = .backup
        backupKey = nil
        advance()
    }

    /// An update never ends the app between a key's making and his saving it.
    func holdUpdates() { supervisor.isRecoveryKeyWaiting = backupKey != nil || isBackupInFlight }

    /// Whether a `backup start` helper run is currently executing in the background.
    public var isBackupInFlight: Bool { backupInFlightTask != nil }

    /// A folder tapped: where the copy would go.
    public func select(folder picked: CloudFolder) {
        guard !isBackupInFlight else { return }
        folder = picked
    }

    /// The cloud a copy would go to, by the folder's first name: what may never read his key.
    public var provider: String {
        guard let folder else { return "Life" }
        return folder.name.components(separatedBy: " ").first ?? "Life"
    }

}
