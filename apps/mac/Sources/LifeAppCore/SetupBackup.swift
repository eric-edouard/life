import Foundation
import LifeAppWire

extension Setup {
    public var backupAnswer: String { folders.isEmpty ? "Skip for now" : "Back up here" }
    public func submitBackup() async {
        guard !startingBackup else { return }
        if folders.isEmpty { await advanceFromBackup() } else { await startBackup() }
    }

    /// Ensures the web address has been read after `started` flipped before leaving Backup so `.address` is live ahead of `.pair`.
    public func advanceFromBackup() async {
        await ensureAddressLoaded()
        advance()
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
        defer { startingBackup = false }
        let made = await host.run(["backup", "start", folder.path])
        guard made.code == 0 else {
            backupWhy = "Life couldn’t make a backup here. Check folder access or choose another drive."
            return
        }
        backupWhy = nil
        backupKey = made.out.trimmed
        await readSettings(refreshVoice: false)
        await refreshVoiceConfiguration()
    }

    /// "I saved it": the key leaves the page, and the next step comes (ensuring `.address` is loaded first).
    public func savedKey() {
        guard backupKey != nil else { return }
        // Clearing the key removes Backup from the live steps. Move from Backup while it is still shown.
        advance()
        backupKey = nil
    }

    public func finishSavedKey() async {
        guard backupKey != nil else { return }
        await ensureAddressLoaded()
        savedKey()
    }

    /// A folder tapped: where the copy would go.
    public func select(folder picked: CloudFolder) { folder = picked }

    /// The cloud a copy would go to, by the folder's first name: what may never read his key.
    public var provider: String {
        guard let folder else { return "Life" }
        return folder.name.components(separatedBy: " ").first ?? "Life"
    }

}
