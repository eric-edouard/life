import AppKit
import LifeAppCore
import SwiftUI

/// Step 2, required Full Disk Access before `init`: turns on macOS permission once up front so Quit & Reopen never
/// interrupts running services or sign-ins later in setup.
struct FullDiskAccessStep: View {
    let setup: Setup
    @State private var showNotListedHelp = false
    @State private var diagnosticsNote: String?
    @State private var diagnosticsFailed = false

    var body: some View {
        SetupPage(
            setup: setup,
            answer: "Open Full Disk Access",
            isAnswerOn: !setup.isCheckingFullDiskAccess,
            act: { setup.openFullDiskAccess() }
        ) {
            Part(at: 0) { Question("Allow Full Disk Access") }
            Part(at: 1) {
                Lead(
                    "Turn on Life in System Settings so it can read the local apps you choose, then choose Quit & Reopen to return here."
                )
            }
            Part(at: 2) {
                Tile {
                    if setup.askedFullDiskAccess {
                        HStack(spacing: Brand.Spacing.row) {
                            Spinner()
                            Text("Waiting for Full Disk Access…")
                                .font(Brand.sans(Brand.TextSize.line))
                                .foregroundStyle(Brand.muted)
                        }
                    } else {
                        Sentence("macOS asks for this once so setup isn’t interrupted later.")
                    }
                    DisclosureGroup("Life isn’t listed?", isExpanded: $showNotListedHelp) {
                        VStack(alignment: .leading, spacing: Brand.Spacing.s) {
                            Sentence(
                                "Click + in System Settings and choose Life in Applications, or drag Life from Finder. Choose Quit & Reopen to return here."
                            )
                            Chip(words: "Show Life in Finder", small: true) {
                                NSWorkspace.shared.activateFileViewerSelecting([Bundle.main.bundleURL])
                            }
                        }
                        .padding(.top, Brand.Spacing.xs)
                    }
                }
            }
            Part(at: 3) {
                VStack(alignment: .leading, spacing: Brand.Spacing.s) {
                    HStack(spacing: Brand.Spacing.s) {
                        Chip(words: setup.isCheckingFullDiskAccess ? "Checking…" : "Check again") {
                            recheckFullDiskAccess()
                        }
                        .disabled(setup.isCheckingFullDiskAccess)
                        QuietChip(words: "Save diagnostics") {
                            switch SetupView.exportDiagnostics(for: setup) {
                            case .success(let name):
                                diagnosticsFailed = false
                                diagnosticsNote = "Saved \(name) to Downloads."
                            case .failure:
                                diagnosticsFailed = true
                                diagnosticsNote = "Couldn’t save diagnostics."
                            }
                        }
                    }
                    if let diagnosticsNote {
                        Text(diagnosticsNote)
                            .font(Brand.sans(Brand.FontSize.small))
                            .foregroundStyle(diagnosticsFailed ? Brand.flag : Brand.muted)
                    }
                    if let why = setup.fullDiskAccessWhy {
                        Text(why)
                            .font(Brand.sans(Brand.TextSize.line))
                            .foregroundStyle(Brand.flag)
                            .fixedSize(horizontal: false, vertical: true)
                    }
                }
            }
            Part(at: 4) {
                PrivacyLine(
                    "Life only reads the sources you choose, and nothing leaves this Mac without your consent."
                )
            }
        }
        .onReceive(NotificationCenter.default.publisher(for: NSApplication.didBecomeActiveNotification)) { _ in
            guard setup.askedFullDiskAccess, !setup.fullDiskAccess else { return }
            recheckFullDiskAccess()
        }
    }

    private func recheckFullDiskAccess() {
        Task { await setup.checkFullDiskAccess() }
    }
}
