import Foundation
import LifeAppWire

extension Setup {
    public var backupAnswer: String { folders.isEmpty ? "Skip for now" : "Back up here" }
    public func submitBackup() async {
        if folders.isEmpty { advance() } else { await startBackup() }
    }

    // MARK: - Step 8: the copy

    /// The cloud folders this Mac already has (`life backup folders`), the first one picked.
    public func readFolders() async {
        let end = host.progress.start(.folders, at: .backup)
        let answer = await readAnswer(["backup", "folders"], as: [CloudFolder].self, operation: .backupFolders)
        end(answer == nil ? .failed : .ok)
        folders = answer ?? []
        if folder == nil { folder = folders.first }
    }

    /// "Back up here": the helper mints the key and prints it once; that key is the page's whole body until he saved it.
    public func startBackup() async {
        guard let folder else { return }
        let made = await host.run(["backup", "start", folder.path])
        guard made.code == 0 else {
            backupWhy = made.err.trimmed.isEmpty ? "Life couldn't make its copy there." : made.err.trimmed
            return
        }
        backupWhy = nil
        backupKey = made.out.trimmed
        await readSettings(refreshVoice: false)
        await refreshVoiceConfiguration()
    }

    /// "I saved it": the key leaves the page, and the last step comes.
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
