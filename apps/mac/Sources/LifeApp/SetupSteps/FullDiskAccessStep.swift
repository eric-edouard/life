import AppKit
import LifeAppCore
import SwiftUI

/// Step 2, required Full Disk Access before `init`: turns on macOS permission once up front so Quit & Reopen never
/// interrupts running services or sign-ins later in setup.
struct FullDiskAccessStep: View {
    let setup: Setup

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
                    "Life reads your notes, messages, mail and photos on this Mac. Turning this on once now avoids interrupting setup later."
                )
            }
            Part(at: 2) { DiskAccessHelp(setup: setup, showOpenButton: false) }
            Part(at: 3) {
                VStack(alignment: .leading, spacing: Brand.Spacing.s) {
                    HStack(spacing: Brand.Spacing.s) {
                        Chip(words: setup.isCheckingFullDiskAccess ? "Checking…" : "Check again") {
                            recheckFullDiskAccess()
                        }
                        .disabled(setup.isCheckingFullDiskAccess)
                        QuietChip(words: "Copy diagnostics…") { SetupView.exportDiagnostics(for: setup) }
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
                    "Required so Life can read local apps on this Mac. Life only reads the sources you choose, and nothing leaves without your consent."
                )
            }
        }
    }

    private func recheckFullDiskAccess() {
        Task { await setup.checkFullDiskAccess() }
    }
}
