import AppKit
import LifeAppCore
import LifeAppWire
import LifeWire
import SwiftUI

/// Step 8, the copy: the cloud folder it goes to, then the recovery key, shown until he says he saved it.
struct BackupStep: View {
    let setup: Setup

    var body: some View {
        if let key = setup.backupKey {
            saved(key)
        } else if setup.isKeyUnread {
            unread
        } else if let repository = setup.backupRepository, !setup.startingBackup, !setup.isBackupInFlight {
            kept(in: repository)
        } else {
            choice
        }
    }

    /// A key he hasn't saved is on its way, or can't be read yet: no answer says it is done.
    private var unread: some View {
        SetupPage(setup: setup, answer: nil, act: {}) {
            Part(at: 0) { Question("Your recovery key") }
            Part(at: 1) { Lead("It opens your backup if this Mac is lost. Life shows it until you say you saved it.") }
            Part(at: 2) {
                HStack {
                    Spinner()
                    if setup.isKeyReadFailed { Sentence("Life couldn’t show your recovery key. Trying again…") }
                }
            }
        }
    }

    /// Opened again once a backup is set: distinguishes verified backup from configured-but-unverified backup.
    private func kept(in repository: String) -> some View {
        SetupPage(setup: setup, answer: "Continue", act: { setup.advance() }) {
            Part(at: 0) { Question(setup.hasBackup ? "Backup is set up and verified" : "Backup is configured") }
            Part(at: 1) {
                Lead(
                    "Encrypted backups run automatically while this Mac is awake, so your memory stays safe if this Mac is lost."
                )
            }
            if !setup.hasBackup {
                Part(at: 2) {
                    Text("Life can’t verify \(repository) right now. Check that the folder is available.")
                        .font(Brand.sans(Brand.TextSize.line)).foregroundStyle(Brand.flag)
                }
            }
        }
    }

    /// Where the copy goes: the cloud folders this Mac already has, and what macOS may ask on the first backup.
    private var choice: some View {
        SetupPage(
            setup: setup,
            answer: setup.folders.isEmpty ? nil : (setup.startingBackup ? "Setting up backup…" : "Back up here"),
            isAnswerOn: setup.canStartBackup,
            act: { Task { await setup.startBackup() } }
        ) {
            Part(at: 0) { Question("Where should Life keep a copy?") }
            Part(at: 1) {
                Lead(
                    "Encrypted backups run automatically while this Mac is awake. Normal sleep stays on; adjust it later under Keep Mac awake."
                )
            }
            if setup.folders.isEmpty {
                Part(at: 2) {
                    Tile {
                        if setup.checkingFolders || !setup.checkedFolders {
                            HStack {
                                Spinner(); Sentence("Looking for cloud folders…")
                            }
                        } else if setup.backupWhy != nil {
                            Sentence(
                                "Life couldn’t check your cloud folders. Allow access if macOS asks, then try again.")
                            Chip(words: "Check again") { Task { await setup.readFolders() } }
                        } else {
                            Sentence("No cloud folder found yet.")
                            Sentence("Sign in to a cloud drive on this Mac. Life checks again automatically.")
                            cloudServiceRow(
                                "icloud", name: "iCloud Drive", detail: "Turn on iCloud Drive in System Settings.")
                            cloudServiceRow(
                                "google-drive", name: "Google Drive", detail: "Sign in to the Google Drive desktop app."
                            )
                            cloudServiceRow(
                                "onedrive", name: "OneDrive", detail: "Sign in to the OneDrive desktop app.")
                            Chip(words: "Check again") { Task { await setup.readFolders() } }
                        }
                    }
                }
                Part(at: 3) { PrivacyLine("You’ll save a recovery key before the first backup.") }
            } else {
                Part(at: 2) { folders.disabled(setup.startingBackup || setup.isBackupInFlight) }
                Part(at: 3) {
                    Tile {
                        if setup.fullDiskAccess {
                            Sentence("Nothing to allow: Full Disk Access covers it.")
                        } else {
                            Sentence("macOS may ask once to let Life use \(name). Choose Allow.")
                        }
                    }
                }
                if setup.startingBackup {
                    Part(at: 4) {
                        HStack(spacing: Brand.Spacing.row) {
                            Spinner()
                            Text("Creating encrypted backup…")
                                .font(Brand.sans(Brand.TextSize.line))
                                .foregroundStyle(Brand.muted)
                            Spacer(minLength: Brand.Size.none)
                            Chip(words: "Stop waiting", small: true) { setup.cancelBackup() }
                        }
                    }
                } else if setup.isBackupInFlight {
                    Part(at: 4) {
                        HStack(spacing: Brand.Spacing.row) {
                            Text("Backup setup is still running in the background.")
                                .font(Brand.sans(Brand.TextSize.line))
                                .foregroundStyle(Brand.muted)
                            Spacer(minLength: Brand.Size.none)
                            Chip(words: "View progress", small: true) { Task { await setup.startBackup() } }
                        }
                    }
                }
                Part(at: 5) {
                    PrivacyLine(
                        "Only a locked copy goes there. Its key stays with you. You can also skip this now and set up backup from Life on your phone after pairing."
                    )
                }
            }
            if let why = setup.backupWhy {
                Part(at: 6) { Text(why).font(Brand.sans(Brand.TextSize.line)).foregroundStyle(Brand.flag) }
            }
        }
        .task { await setup.discoverFolders() }
    }

    private func cloudServiceRow(_ icon: String, name: String, detail: String) -> some View {
        HStack(spacing: Brand.Spacing.m) {
            Integration.icon(icon, size: Brand.Size.compactIntegrationIcon)
            VStack(alignment: .leading, spacing: Brand.Spacing.optical) {
                Text(name).font(Brand.sans(Brand.TextSize.line, Brand.Weight.semibold))
                Text(detail).font(Brand.sans(Brand.FontSize.small)).foregroundStyle(Brand.muted)
            }
        }
    }

    private var folders: some View {
        VStack(spacing: Brand.Spacing.s) {
            ForEach(setup.folders) { folder in
                OptionCard(
                    title: folder.name,
                    small: folder.free.map { "Found on this Mac, \($0) free" } ?? "Found on this Mac",
                    iconName: Integration.cloudFolderIconName(for: folder.name),
                    chosen: setup.folder?.path == folder.path
                ) { setup.select(folder: folder) }
            }
        }
    }

    /// The key: what he copies, and the one sentence saying nobody else can open the copy.
    private func saved(_ key: String) -> some View {
        SetupPage(setup: setup, answer: "I saved it", act: { Task { await setup.savedKey() } }) {
            Part(at: 0) { Question("Keep this key somewhere safe") }
            Part(at: 1) {
                Lead(
                    "Save this key outside this Mac and outside \(setup.provider), such as in a password manager or on paper. Life shows it until you confirm."
                )
            }
            Part(at: 2) { KeyBlock(key: key) }
            Part(at: 3) {
                HStack {
                    Spacer()
                    CopyChip(text: key)
                    Spacer()
                }
            }
            Part(at: 4) {
                PrivacyLine("Without this key nobody can read the copy: not \(setup.provider), not Life’s developer.")
            }
            if let why = setup.backupWhy {
                Part(at: 5) { Text(why).font(Brand.sans(Brand.TextSize.line)).foregroundStyle(Brand.flag) }
            }
        }
    }

    /// The cloud's own name, for the two sentences that name it.
    private var name: String {
        setup.folder?.name ?? "the folder you pick"
    }

}
