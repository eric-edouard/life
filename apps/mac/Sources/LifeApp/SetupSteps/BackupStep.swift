import AppKit
import LifeAppCore
import LifeAppWire
import SwiftUI

/// Step 8, the copy: the cloud folder it goes to, then the recovery key shown once and never again.
struct BackupStep: View {
    let setup: Setup

    var body: some View {
        if let key = setup.backupKey {
            saved(key)
        } else {
            choice
        }
    }

    /// Where the copy goes: the cloud folders this Mac already has, and what macOS may ask on the first night.
    private var choice: some View {
        SetupPage(
            setup: setup, answer: setup.folders.isEmpty ? "Skip for now" : "Back up here",
            act: { start() }
        ) {
            Part(at: 0) { Question("Where should Life keep a copy?") }
            Part(at: 1) { Lead("Every night, encrypted, so a lost Mac loses nothing.") }
            if setup.folders.isEmpty {
                Part(at: 2) { Sentence("No iCloud Drive, Google Drive or OneDrive on this Mac yet.") }
            } else {
                Part(at: 2) { folders }
                Part(at: 3) {
                    Tile {
                        if setup.fullDiskAccess {
                            Sentence("Nothing to allow: Full Disk Access covers it.")
                        } else {
                            Sentence("macOS may ask once to let Life use \(name). Choose Allow.")
                        }
                    }
                }
                Part(at: 4) { Chip(words: "Skip for now") { setup.advance() } }
                Part(at: 5) { PrivacyLine("Only a locked copy goes there. Its key stays with you.") }
            }
            if let why = setup.backupWhy {
                Part(at: 6) { Text(why).font(Brand.sans(Brand.TextSize.line)).foregroundStyle(Brand.flag) }
            }
        }
        .task { await setup.readFolders() }
    }

    private var folders: some View {
        VStack(spacing: 8) {
            ForEach(setup.folders) { folder in
                OptionCard(
                    title: folder.name,
                    small: folder.free.map { "Found on this Mac, \($0) free" } ?? "Found on this Mac",
                    chosen: setup.folder?.path == folder.path
                ) { setup.select(folder: folder) }
            }
        }
    }

    /// The key, once: what he copies, and the one sentence saying nobody else can open the copy.
    private func saved(_ key: String) -> some View {
        SetupPage(setup: setup, answer: "I saved it", act: { setup.savedKey() }) {
            Part(at: 0) { Question("Keep this key somewhere safe") }
            Part(at: 1) { Lead("It opens your backup if this Mac is lost. It is shown only now.") }
            Part(at: 2) { KeyBlock(key: key) }
            Part(at: 3) {
                HStack {
                    Spacer()
                    Chip(words: "Copy") {
                        NSPasteboard.general.clearContents()
                        NSPasteboard.general.setString(key, forType: .string)
                    }
                    Spacer()
                }
            }
            Part(at: 4) {
                PrivacyLine("Without this key nobody can read the copy: not \(setup.provider), not Life’s developer.")
            }
        }
    }

    /// The cloud's own name, for the two sentences that name it.
    private var name: String {
        setup.folder?.name ?? "this folder"
    }

    private func start() {
        guard !setup.folders.isEmpty else {
            setup.advance()
            return
        }
        Task { await setup.startBackup() }
    }
}
