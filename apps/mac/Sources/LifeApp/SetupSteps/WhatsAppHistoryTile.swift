import AppKit
import LifeAppCore
import LifeAppWire
import LifeWire
import SwiftUI

struct WhatsAppHistoryTile: View {
    let setup: Setup
    @State private var status: WhatsAppHistory?
    @State private var request = 0
    @State private var started = 0
    @State private var busy = true
    @State private var needsInstall = false

    var body: some View {
        Tile {
            if status?.phase == .ready, !needsInstall {
                HStack(alignment: .center, spacing: Brand.Spacing.content) {
                    Integration.icon("whatsapp", size: Brand.Size.integrationIcon)
                    VStack(alignment: .leading, spacing: Brand.Spacing.xs) {
                        Text("Older WhatsApp chats").font(Brand.sans(Brand.TextSize.line, Brand.Weight.semibold))
                        Sentence("Optional. Add chats from before you linked Life using WhatsApp on this Mac.")
                    }
                    Spacer(minLength: Brand.Spacing.row)
                    importButton("Import older chats")
                }
            } else {
                HStack(spacing: Brand.Spacing.m) {
                    Integration.icon("whatsapp", size: Brand.Size.compactIntegrationIcon)
                    Text("Older WhatsApp chats").font(Brand.sans(Brand.TextSize.line, Brand.Weight.semibold))
                }
                switch status?.phase {
                case .copying:
                    HStack {
                        Spinner()
                        Sentence("Added \(status?.added ?? 0) messages so far. You can continue setup.")
                    }
                case .done:
                    let count = status?.added ?? 0
                    Sentence(count == 0 ? "No more messages to add from this Mac." : "Added \(count) older messages.")
                    importButton("Check again")
                case .access:
                    Sentence(
                        "To import older chats, allow Life Full Disk Access, then return here. Your WhatsApp link works without it."
                    )
                    Chip(words: "Open System Settings") { setup.openFullDiskAccess() }
                    importButton("Try again")
                case .missing, .unverified:
                    Sentence(
                        status?.phase == .missing
                            ? "Open WhatsApp on this Mac and link the same account. Wait for chats to appear."
                            : "Life couldn’t match the accounts. Check that both have synced a direct message you sent."
                    )
                    Chip(words: "Open WhatsApp") { openDesktop() }
                    importButton("Try again")
                case .disconnected:
                    Sentence("Wait for WhatsApp to finish linking. If it’s disconnected, reconnect in Messaging.")
                    importButton("Try again")
                case .failed, .none:
                    if busy {
                        Spinner()
                    } else {
                        Sentence("Life couldn’t check the import. Your existing chats are safe.")
                        importButton("Try again")
                    }
                case .ready:
                    Sentence("Optional. Add chats from before you linked Life using WhatsApp on this Mac.")
                    Sentence("Install WhatsApp from the Mac App Store, link the same account, then try again.")
                    HStack(spacing: Brand.Spacing.s) {
                        Chip(words: "Open App Store") { openDesktop() }
                        importButton("Try again")
                    }
                }
            }
        }
        .task(id: request) {
            await pollHistory()
        }
    }

    private func pollHistory() async {
        busy = true
        var start = request > started
        started = request
        repeat {
            let next = await setup.whatsAppHistory(start: start)
            guard !Task.isCancelled else { return }
            status = next
            busy = false
            guard next?.phase == .copying else { return }
            start = false
            guard await Setup.wait(Setup.PollInterval.whatsAppHistory) else { return }
        } while !Task.isCancelled
    }

    private func importButton(_ label: String) -> some View {
        Chip(words: label) {
            if NSWorkspace.shared.urlForApplication(withBundleIdentifier: "net.whatsapp.WhatsApp") == nil {
                needsInstall = true
                openDesktop()
            } else {
                needsInstall = false
                busy = true
                request += 1
            }
        }.disabled(busy)
    }

    private func openDesktop() {
        // Only on a click. The App Store gets the public app id, never a chat or account.
        if let app = NSWorkspace.shared.urlForApplication(withBundleIdentifier: "net.whatsapp.WhatsApp")
            ?? URL(string: "macappstore://apps.apple.com/app/id310633997")
        {
            NSWorkspace.shared.open(app)
        }
    }
}
