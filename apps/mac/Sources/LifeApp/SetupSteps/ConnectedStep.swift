import AppKit
import LifeAppCore
import LifeAppWire
import LifeWire
import SwiftUI

/// Calm closing screen shown once phone pairing is confirmed (`"You're connected"`) or explicitly deferred
/// (`"Almost ready"`). Displays verified capabilities, honest background web-address status, menu bar location,
/// and one deterministic next useful action without ever silently auto-closing.
struct ConnectedStep: View {
    let setup: Setup
    let state: Setup.ClosingState
    @State private var showMoreSettings = false

    private var isConnected: Bool { state == .connected }

    var body: some View {
        VStack(spacing: Brand.Spacing.none) {
            ScrollView {
                VStack(alignment: .leading, spacing: Brand.Spacing.content) {
                    Part(at: 0) { Mark() }
                    Part(at: 1) { Question(isConnected ? "You’re connected" : "Almost ready") }
                    Part(at: 2) {
                        Lead(
                            isConnected
                                ? "Life is running on this Mac and connected to your iPhone."
                                : "Life is running on this Mac, and your iPhone isn’t paired yet."
                        )
                    }
                    Part(at: 3) { capabilitiesTile }
                    if isConnected, let next = setup.nextUsefulAction {
                        Part(at: 4) { nextActionTile(next) }
                    }
                    Part(at: 5) {
                        Sentence(
                            "Life stays in your menu bar. Click the L icon any time for status, sources or settings."
                        )
                    }
                    Part(at: 6) {
                        let featured: SetupStep? = isConnected ? setup.nextUsefulAction?.step : nil
                        DisclosureGroup("More settings", isExpanded: $showMoreSettings) {
                            WrapLayout(spacing: Brand.Spacing.s) {
                                if featured != .sources {
                                    QuietChip(words: "Sources") { setup.openFromClosing(.sources) }
                                }
                                if featured != .langs {
                                    QuietChip(words: "Voice & languages") { setup.openFromClosing(.langs) }
                                }
                                if featured != .backup {
                                    QuietChip(words: "Backup") { setup.openFromClosing(.backup) }
                                }
                                if featured != .agents {
                                    QuietChip(words: "AI accounts") { setup.openFromClosing(.agents) }
                                }
                                if featured != .address {
                                    QuietChip(words: "Web address") { setup.openFromClosing(.address) }
                                }
                                QuietChip(words: "Review setup") { setup.openFromClosing(.computer) }
                            }
                            .padding(.top, Brand.Spacing.xs)
                        }
                        .font(Brand.sans(Brand.TextSize.line))
                        .foregroundStyle(Brand.muted)
                    }
                }
                .frame(maxWidth: .infinity, alignment: .leading)
                .padding(.bottom, Brand.Spacing.m)
            }
            .scrollIndicators(.automatic)
            footer
        }
        .padding(.top, Brand.Spacing.s)
        .padding(.horizontal, Brand.Spacing.pageGutter)
        .padding(.bottom, Brand.Spacing.pageBottom)
    }

    private var capabilitiesTile: some View {
        Tile {
            GroupHeading(words: "What’s ready")
            capabilityRow(label: "Memory", status: memorySummary)
            capabilityRow(label: "Ask Life & agents", status: agentSummary)
            if isConnected {
                webAddressRow
            } else {
                HStack(spacing: Brand.Spacing.row) {
                    Text("iPhone")
                        .font(Brand.sans(Brand.TextSize.line))
                        .foregroundStyle(Brand.muted)
                    Spacer()
                    Text("Not paired yet")
                        .font(Brand.sans(Brand.TextSize.line))
                        .foregroundStyle(Brand.flag)
                }
            }
            if let voice = setup.voiceWhere { Sentence(voice) }
        }
    }

    private var memorySummary: (text: String, ok: Bool) {
        if let readiness = setup.aiReadiness {
            switch readiness.memory {
            case .ready(let provider): return ("Ready with \(provider)", true)
            case .checking(let line): return (line, false)
            case .memoryOnly(let line), .notReady(let line): return (line, false)
            }
        }
        if setup.aiIntegration?.state == .working {
            return ("Ready", true)
        }
        return ("Setting up", false)
    }

    private var agentSummary: (text: String, ok: Bool) {
        if let readiness = setup.aiReadiness {
            switch readiness.agents {
            case .ready(let provider): return ("Ready with \(provider)", true)
            case .checking(let line): return (line, false)
            case .memoryOnly: return ("Memory only. Add an agent account any time.", false)
            case .notReady(let line): return (line, false)
            }
        }
        return ("Checking…", false)
    }

    private func capabilityRow(label: String, status: (text: String, ok: Bool)) -> some View {
        HStack(alignment: .firstTextBaseline, spacing: Brand.Spacing.row) {
            Text(label)
                .font(Brand.sans(Brand.TextSize.line))
                .foregroundStyle(Brand.muted)
            Spacer(minLength: Brand.Spacing.row)
            Text(status.ok ? "✓ \(status.text)" : status.text)
                .font(Brand.sans(Brand.TextSize.line))
                .foregroundStyle(status.ok ? Brand.ok : Brand.fg)
                .multilineTextAlignment(.trailing)
                .fixedSize(horizontal: false, vertical: true)
        }
    }

    @ViewBuilder private var webAddressRow: some View {
        HStack(alignment: .firstTextBaseline, spacing: Brand.Spacing.row) {
            Text("Web address")
                .font(Brand.sans(Brand.TextSize.line))
                .foregroundStyle(Brand.muted)
            Spacer(minLength: Brand.Spacing.row)
            if let ready = setup.address.readyAddress {
                Text(ready)
                    .font(Brand.mono(Brand.TextSize.line))
                    .foregroundStyle(Brand.fg)
                    .textSelection(.enabled)
                    .multilineTextAlignment(.trailing)
                    .fixedSize(horizontal: false, vertical: true)
                CopyChip(text: ready)
            } else if setup.address.lastReadFailed {
                Text("Couldn’t check")
                    .font(Brand.sans(Brand.TextSize.line))
                    .foregroundStyle(Brand.flag)
                Chip(words: "Retry", small: true) { Task { await setup.address.read() } }
            } else if setup.address.pendingName != nil || setup.address.currentAddress != nil {
                Text("Setting up…")
                    .font(Brand.sans(Brand.TextSize.line))
                    .foregroundStyle(Brand.muted)
            } else if setup.address.isReading || !setup.address.hasReadOnce {
                Text("Checking…")
                    .font(Brand.sans(Brand.TextSize.line))
                    .foregroundStyle(Brand.muted)
            } else {
                Text("Not set up")
                    .font(Brand.sans(Brand.TextSize.line))
                    .foregroundStyle(Brand.muted)
                Chip(words: "Set up", small: true) { setup.openFromClosing(.address) }
            }
        }
    }

    private func nextActionTile(_ next: Setup.NextUsefulAction) -> some View {
        Tile {
            HStack(alignment: .center, spacing: Brand.Spacing.row) {
                VStack(alignment: .leading, spacing: Brand.Spacing.xs) {
                    Text(next.title)
                        .font(Brand.sans(Brand.TextSize.body, Brand.Weight.bold))
                        .foregroundStyle(Brand.fg)
                    Sentence(next.detail)
                }
                Spacer(minLength: Brand.Spacing.row)
                Chip(words: next.button) { setup.openFromClosing(next.step) }
            }
        }
    }

    private var footer: some View {
        HStack(spacing: Brand.Spacing.m) {
            if isConnected {
                Spacer()
                Button("Done") { setup.finish() }
                    .buttonStyle(CreamButton())
            } else {
                Chip(words: "Pair now") { setup.openFromClosing(.pair) }
                Spacer()
                Button("Close for now") { setup.closeForNow() }
                    .buttonStyle(CreamButton())
            }
        }
        .padding(.top, Brand.Spacing.m)
    }
}
