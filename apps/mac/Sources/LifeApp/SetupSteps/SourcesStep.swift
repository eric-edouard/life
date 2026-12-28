import AppKit
import LifeAppCore
import LifeAppWire
import LifeWire
import SwiftUI

/// Step 5, what Life reads: one permission opens most of it, so it is asked once and what needs it is grouped apart from
/// what only needs a sign-in.
struct SourcesStep: View {
    @Bindable var setup: Setup
    @State private var showAddAnotherGoogle = false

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
                    rows(setup.permissionSources)
                }
                if !setup.otherSources.isEmpty {
                    Part(at: 4) { GroupHeading(words: "And these") }
                    Part(at: 5) { rows(setup.otherSources) }
                }
            }
            if !setup.say.isEmpty {
                Part(at: 6) {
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
                VStack(alignment: .leading, spacing: Brand.Spacing.s) {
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
                    if integration.id == "google" {
                        googleControls
                    }
                }
            }
        }
    }

    @ViewBuilder private var googleControls: some View {
        if setup.isGoogleConnected {
            DisclosureGroup("Add another Google account", isExpanded: $showAddAnotherGoogle) {
                Tile {
                    Field(label: "Google email address", text: $setup.extraGoogle)
                        .disabled(setup.sourceProgress != nil)
                    Lead(Setup.googleUnverifiedNote)
                    Chip(words: "Connect account") { connectAnotherGoogle() }
                        .disabled(setup.isSigningInToGoogle || setup.sourceProgress != nil)
                        .opacity(
                            setup.isSigningInToGoogle || setup.sourceProgress != nil
                                ? Brand.Opacity.disabled : Brand.Opacity.opaque)
                }
                .padding(.top, Brand.Spacing.xs)
            }
            .font(Brand.sans(Brand.TextSize.line))
            .foregroundStyle(Brand.muted)
        } else if setup.needsGoogleReconnect {
            Tile {
                Sentence("Sign-in didn’t finish. Try again with this account or choose another.")
                Field(label: "Reconnect Google", text: $setup.extraGoogle)
                    .disabled(setup.sourceProgress != nil)
                Lead(Setup.googleUnverifiedNote)
                Chip(words: "Try again") { connectAnotherGoogle() }
                    .disabled(setup.isSigningInToGoogle || setup.sourceProgress != nil)
                    .opacity(
                        setup.isSigningInToGoogle || setup.sourceProgress != nil
                            ? Brand.Opacity.disabled : Brand.Opacity.opaque)
            }
            .onAppear {
                if setup.extraGoogle.trimmed.isEmpty {
                    let known = setup.googleEmail.trimmed.isEmpty ? setup.email.trimmed : setup.googleEmail.trimmed
                    if !known.isEmpty { setup.extraGoogle = known }
                }
            }
        } else if setup.ticked.contains("google") {
            Tile {
                Field(label: "Google email address", text: $setup.googleEmail)
                    .disabled(setup.sourceProgress != nil)
                Lead(Setup.googleUnverifiedNote)
                if setup.rowWhy["google"] != nil {
                    Chip(words: "Try again") { connectOrAdvance() }
                        .disabled(setup.isSigningInToGoogle || setup.sourceProgress != nil)
                        .opacity(
                            setup.isSigningInToGoogle || setup.sourceProgress != nil
                                ? Brand.Opacity.disabled : Brand.Opacity.opaque)
                }
            }
        }
    }
}
