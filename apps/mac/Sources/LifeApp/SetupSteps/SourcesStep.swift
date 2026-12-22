import AppKit
import LifeAppCore
import LifeAppWire
import LifeWire
import SwiftUI

/// Step 5, what Life reads: one permission opens most of it, so it is asked once and what needs it is grouped apart from
/// what only needs a sign-in.
struct SourcesStep: View {
    @Bindable var setup: Setup

    private func connectOrAdvance() { Task { await setup.connectOrAdvance() } }
    private func connectAnotherGoogle() { Task { await setup.connectAnotherGoogle() } }

    var body: some View {
        SetupPage(
            setup: setup, answer: setup.sourcesAnswer, isAnswerOn: setup.sourceProgress == nil,
            act: { connectOrAdvance() }
        ) {
            Part(at: 0) { Question("What should Life read?") }
            Part(at: 1) {
                Lead("The more it reads, the more it can answer. Tick what you want; add the rest any time.")
            }
            if setup.permissionSources.isEmpty {
                Part(at: 2) { rows(setup.otherSources) }
            } else {
                Part(at: 2) {
                    GroupHeading(words: "One permission opens these", note: "Full Disk Access, in System Settings")
                }
                Part(at: 3) {
                    if !setup.fullDiskAccess {
                        DiskAccessHelp(setup: setup)
                            .disabled(setup.sourceProgress != nil)
                            .opacity(
                                setup.sourceProgress != nil ? Brand.Opacity.disabled : Brand.Opacity.opaque)
                    }
                    rows(setup.permissionSources)
                }
                Part(at: 4) { GroupHeading(words: "And these") }
                Part(at: 5) { rows(setup.otherSources) }
            }
            if setup.isGoogleConnected {
                Part(at: 6) {
                    Tile {
                        Field(label: "Add another Google account", text: $setup.extraGoogle)
                            .disabled(setup.sourceProgress != nil)
                        Lead(Setup.googleUnverifiedNote)
                        Chip(words: "Connect account") { connectAnotherGoogle() }
                            .disabled(setup.isSigningInToGoogle || setup.sourceProgress != nil)
                            .opacity(
                                setup.isSigningInToGoogle || setup.sourceProgress != nil
                                    ? Brand.Opacity.disabled : Brand.Opacity.opaque)
                    }
                }
            } else if setup.ticked.contains("google") {
                Part(at: 6) {
                    Tile {
                        Field(label: "Google email address", text: $setup.googleEmail)
                            .disabled(setup.sourceProgress != nil)
                        Lead(Setup.googleUnverifiedNote)
                    }
                }
            }
            if !setup.say.isEmpty {
                Part(at: 7) {
                    VStack(alignment: .leading, spacing: Brand.Spacing.row) {
                        ForEach(Array(setup.say.enumerated()), id: \.offset) { _, words in Sentence(words) }
                    }
                }
            }
        }
    }

    /// One group of sources, a row each: what it is good for, what leaves, and where it stands.
    private func rows(_ list: [Integration]) -> some View {
        let isBusy = setup.sourceProgress != nil
        return VStack(spacing: Brand.Spacing.section) {
            ForEach(list) { integration in
                SourceRow(
                    integration: integration,
                    ticked: setup.ticked.contains(integration.id) || integration.isSwitchedOn,
                    why: setup.rowWhy[integration.id],
                    act: {
                        guard setup.sourceProgress == nil else { return }
                        setup.toggle(integration)
                    },
                    fix: { setup.openFullDiskAccess() }
                )
                .disabled(isBusy)
                .opacity(isBusy ? Brand.Opacity.disabled : Brand.Opacity.opaque)
            }
        }
    }
}

/// Finder reveals the installed app so it can be dragged onto the permission list.
struct DiskAccessHelp: View {
    let setup: Setup
    var showOpenButton = true

    var body: some View {
        Tile {
            Sentence("To read local apps, turn on Life in Full Disk Access. Life only reads the sources you choose.")
            Sentence(
                "If Life isn’t listed, click + and choose Life in Applications, or drag Life from Finder. Choose Quit & Reopen to return here."
            )
            HStack(spacing: Brand.Spacing.s) {
                if showOpenButton {
                    Chip(words: "Open Full Disk Access") { setup.openFullDiskAccess() }
                }
                Chip(words: "Show Life in Finder") {
                    NSWorkspace.shared.activateFileViewerSelecting([Bundle.main.bundleURL])
                }
            }
        }
    }
}
