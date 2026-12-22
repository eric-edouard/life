import AppKit
import LifeAppCore
import LifeAppWire
import LifeWire
import SwiftUI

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
                VStack(spacing: Brand.Spacing.section) {
                    ForEach(setup.messagingIntegrations) { integration in
                        messagingRow(integration)
                        if integration.id == "network:whatsapp", setup.showsWhatsAppHistoryInMessaging {
                            WhatsAppHistoryTile(setup: setup)
                        }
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
        HStack(alignment: .top, spacing: Brand.Spacing.content) {
            Integration.icon(integration.icon, size: Brand.Size.integrationIcon)
            VStack(alignment: .leading, spacing: Brand.Spacing.xs) {
                Text(integration.name).font(Brand.sans(Brand.TextSize.title, Brand.Weight.bold))
                if integration.state != .working {
                    Text(Self.methodNote(for: integration))
                        .font(Brand.sans(Brand.TextSize.line))
                        .foregroundStyle(Brand.muted)
                }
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

    private static func methodNote(for integration: Integration) -> String {
        switch integration.network {
        case "whatsapp":
            "Scan a QR code with WhatsApp on your phone, or link with your phone number."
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
                Chip(words: setup.restartingBridge == integration.id ? "Retrying…" : "Retry", small: true) {
                    Task { await setup.restartBridge(integration) }
                }
                .disabled(setup.restartingBridge != nil)
            }
        case .off:
            Chip(words: "Connect", small: true) { setup.openNetworkSignIn(integration) }
        }
    }
}
