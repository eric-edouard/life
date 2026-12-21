import AppKit
import LifeAppCore
import LifeAppWire
import LifeWire
import SwiftUI

/// Step 6, messaging apps on this Mac: WhatsApp reader (Full Disk Access) + optional send-bridge QR, plus Telegram,
/// LINE, Instagram, Messenger and LinkedIn signed in locally on this Mac.
struct MessagingStep: View {
    let setup: Setup

    private func checkAutomation() { Task { await setup.checkAutomation() } }
    private func turnAutomationOff() { Task { await setup.turnAutomationOff() } }

    var body: some View {
        SetupPage(
            setup: setup,
            answer: setup.messagingAnswer,
            act: { setup.advance() }
        ) {
            Part(at: 0) { Question("Any messaging apps?") }
            Part(at: 1) {
                Lead(
                    "Choose the apps you use. If an app signs you out later, you can reconnect it in Life on your phone."
                )
            }
            Part(at: 2) {
                if setup.messagingIntegrations.contains(where: \.isMissingFullDiskAccess) {
                    DiskAccessHelp(setup: setup)
                }
                VStack(spacing: Brand.Spacing.section) {
                    ForEach(setup.messagingIntegrations) { integration in
                        messagingRow(integration)
                    }
                }
            }
            if setup.readsImessage {
                Part(at: 3) {
                    MessagesAutomationTile(
                        automation: setup.automation, acts: setup.catalog?.automationActs ?? [],
                        check: { checkAutomation() },
                        turnOff: { turnAutomationOff() }
                    )
                    .task { await setup.readAutomation() }
                }
            }
            if let why = setup.saveWhy {
                Part(at: 4) { Text(why).font(Brand.sans(Brand.TextSize.line)).foregroundStyle(Brand.flag) }
            }
            if !setup.say.isEmpty {
                Part(at: 5) {
                    VStack(alignment: .leading, spacing: Brand.Spacing.row) {
                        ForEach(Array(setup.say.enumerated()), id: \.offset) { _, words in Sentence(words) }
                    }
                }
            }
        }
    }

    @ViewBuilder private func messagingRow(_ integration: Integration) -> some View {
        if integration.requiresFullDiskAccess {
            // WhatsApp: reading comes from the Mac app under Full Disk Access; bridge QR pairing is optional for sending.
            HStack(alignment: .top, spacing: Brand.Spacing.content) {
                Integration.icon(integration.icon, size: Brand.Size.integrationIcon)
                VStack(alignment: .leading, spacing: Brand.Spacing.xs) {
                    HStack(spacing: Brand.Spacing.s) {
                        Text(integration.name).font(Brand.sans(Brand.TextSize.title, Brand.Weight.bold))
                        if integration.isSwitchedOn, !integration.isMissingFullDiskAccess, integration.state == .working
                        {
                            Text(integration.bridgeLinked == true ? "Ready" : "Read only")
                                .font(Brand.sans(Brand.FontSize.small, Brand.Weight.semibold))
                                .foregroundStyle(Brand.ok)
                        }
                    }
                    Text(
                        "Reads from WhatsApp on this Mac under Full Disk Access. Optional QR link lets Life send approved drafts."
                    )
                    .font(Brand.sans(Brand.TextSize.line))
                    .foregroundStyle(Brand.muted)
                    if integration.state == .broken || integration.state == .waitingOnUser, let why = integration.why {
                        Text(why).font(Brand.sans(Brand.TextSize.line)).foregroundStyle(Brand.flag)
                    } else {
                        if integration.state == .connecting,
                            let progress = integration.backfill ?? integration.why, !progress.isEmpty
                        {
                            Text(progress).font(Brand.sans(Brand.TextSize.line)).foregroundStyle(Brand.muted)
                        } else if integration.state == .working, let holds = integration.holds, !holds.isEmpty {
                            Text(holds).font(Brand.sans(Brand.TextSize.line)).foregroundStyle(Brand.muted)
                        }
                        PrivacyLine(integration.privacy)
                    }
                }
                Spacer(minLength: Brand.Size.minimumGap)
                whatsAppControl(integration).padding(.top, Brand.Spacing.xs)
            }
        } else {
            HStack(alignment: .top, spacing: Brand.Spacing.content) {
                Integration.icon(integration.icon, size: Brand.Size.integrationIcon)
                VStack(alignment: .leading, spacing: Brand.Spacing.xs) {
                    Text(integration.name).font(Brand.sans(Brand.TextSize.title, Brand.Weight.bold))
                    Text(Self.methodNote(for: integration))
                        .font(Brand.sans(Brand.TextSize.line))
                        .foregroundStyle(Brand.muted)
                    if integration.state == .broken || integration.state == .waitingOnUser, let why = integration.why {
                        Text(why).font(Brand.sans(Brand.TextSize.line)).foregroundStyle(Brand.flag)
                    } else {
                        if integration.state == .connecting,
                            let progress = integration.backfill ?? integration.why, !progress.isEmpty
                        {
                            Text(progress).font(Brand.sans(Brand.TextSize.line)).foregroundStyle(Brand.muted)
                        } else if integration.state == .working, let holds = integration.holds, !holds.isEmpty {
                            Text(holds).font(Brand.sans(Brand.TextSize.line)).foregroundStyle(Brand.muted)
                        }
                        PrivacyLine(integration.privacy)
                    }
                }
                Spacer(minLength: Brand.Size.minimumGap)
                bridgeControl(integration).padding(.top, Brand.Spacing.xs)
            }
        }
    }

    @ViewBuilder private func whatsAppControl(_ integration: Integration) -> some View {
        if let progress = setup.sourceProgress {
            HStack {
                Spinner(); Sentence(progress)
            }
        } else if integration.isMissingFullDiskAccess {
            Chip(words: "Open System Settings", small: true) { setup.openFullDiskAccess() }
        } else if integration.state == .connecting {
            Text("Connecting").font(Brand.sans(Brand.TextSize.line)).foregroundStyle(Brand.muted)
        } else if integration.state == .broken {
            Text("!").font(Brand.sans(Brand.TextSize.line, Brand.Weight.bold)).foregroundStyle(Brand.flag)
        } else if !integration.isSwitchedOn && setup.whatsAppSaved {
            Sentence("Enabled. Checking access…")
        } else if !integration.isSwitchedOn {
            Chip(words: "Enable", small: true) { Task { await setup.enableWhatsAppReader() } }
        } else if integration.bridgeLinked == true {
            EmptyView()
        } else {
            Chip(
                words: integration.needsSignIn == true ? "Sign back in" : "Link QR to send",
                small: true
            ) {
                setup.openNetworkSignIn(integration)
            }
        }
    }

    private static func methodNote(for integration: Integration) -> String {
        switch integration.network {
        case "telegram":
            "Uses your Telegram API keys and a QR code (or phone number)."
        case "line":
            "Sign in with your LINE email, password, and phone PIN."
        case "instagram", "messenger", "linkedin":
            "Signs in through a private window on this Mac, with your password or a code."
        default:
            "Connects locally through a bridge on this Mac."
        }
    }

    @ViewBuilder private func bridgeControl(_ integration: Integration) -> some View {
        switch integration.state {
        case .working:
            Text("Ready").font(Brand.sans(Brand.TextSize.line, Brand.Weight.bold)).foregroundStyle(Brand.ok)
        case .connecting:
            Text("Connecting").font(Brand.sans(Brand.TextSize.line)).foregroundStyle(Brand.muted)
        case .broken, .waitingOnUser, .unknown:
            if integration.needsSignIn == true {
                Chip(words: "Sign back in", small: true) { setup.openNetworkSignIn(integration) }
            } else {
                Text("!").font(Brand.sans(Brand.TextSize.line, Brand.Weight.bold)).foregroundStyle(Brand.flag)
            }
        case .off:
            Chip(words: "Connect", small: true) { setup.openNetworkSignIn(integration) }
        }
    }
}
