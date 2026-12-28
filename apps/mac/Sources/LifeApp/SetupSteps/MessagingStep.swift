import AppKit
import LifeAppCore
import LifeAppWire
import LifeWire
import SwiftUI

/// "Any messaging apps?": one row per network, its state and its one control. Its words are the setup catalog's, which
/// Windows' page draws too.
struct MessagingStep: View {
    let setup: Setup

    var body: some View {
        if let words = setup.catalog?.messaging {
            MessagingRows(setup: setup, words: words)
        }
    }
}

private struct MessagingRows: View {
    let setup: Setup
    let words: MessagingWords
    @State private var expandedNetworkID: String?

    private func checkAutomation() { Task { await setup.checkAutomation() } }
    private func turnAutomationOff() { Task { await setup.turnAutomationOff() } }

    var body: some View {
        SetupPage(
            setup: setup,
            answer: setup.messagingAnswer,
            act: { setup.advance() }
        ) {
            Part(at: 0) { Question(words.title) }
            Part(at: 1) {
                Lead("Choose the apps you want Life to read.")
            }
            Part(at: 2) {
                VStack(spacing: Brand.Spacing.section) {
                    ForEach(setup.messagingIntegrations) { integration in
                        messagingRow(integration)
                    }
                }
            }
            Part(at: 3) {
                PrivacyLine("Chats come to this Mac. What Life reads goes to your chosen AI.")
            }
            if setup.showsWhatsAppHistoryInMessaging {
                Part(at: 4) {
                    WhatsAppHistoryTile(setup: setup)
                }
            }
            if setup.readsImessage {
                Part(at: 5) {
                    MessagesAutomationTile(
                        automation: setup.automation, acts: setup.catalog?.automationActs ?? [],
                        check: { checkAutomation() },
                        turnOff: { turnAutomationOff() },
                        openPermissions: { row in setup.openPermissions(row: row) }
                    )
                    .task { await setup.readAutomation() }
                }
            }
            if let why = setup.saveWhy {
                Part(at: 6) { Text(why).font(Brand.sans(Brand.TextSize.line)).foregroundStyle(Brand.flag) }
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

    private static func conciseMethod(for network: String?) -> String {
        switch network {
        case "line": "Email, password and phone PIN"
        case "instagram", "messenger", "linkedin": "Private sign-in window"
        case "telegram", "whatsapp": "QR code or phone number"
        default: "Local bridge on this Mac"
        }
    }

    @ViewBuilder private func messagingRow(_ integration: Integration) -> some View {
        let canConnect =
            integration.state == .off
            || (integration.needsSignIn == true && [.broken, .waitingOnUser, .unknown].contains(integration.state))
        let isExpanded = canConnect && expandedNetworkID == integration.id
        VStack(alignment: .leading, spacing: Brand.Spacing.s) {
            HStack(alignment: .top, spacing: Brand.Spacing.content) {
                Integration.icon(integration.icon, size: Brand.Size.integrationIcon)
                VStack(alignment: .leading, spacing: Brand.Spacing.xs) {
                    Text(integration.name).font(Brand.sans(Brand.TextSize.title, Brand.Weight.bold))
                    if integration.state != .working {
                        Text(Self.conciseMethod(for: integration.network))
                            .font(Brand.sans(Brand.TextSize.line))
                            .foregroundStyle(Brand.muted)
                    }
                    if integration.state == .broken || integration.state == .waitingOnUser, let why = integration.why {
                        Text(why).font(Brand.sans(Brand.TextSize.line)).foregroundStyle(Brand.flag)
                    } else if integration.state == .connecting,
                        let progress = integration.backfill ?? integration.why, !progress.isEmpty
                    {
                        Text(progress).font(Brand.sans(Brand.TextSize.line)).foregroundStyle(Brand.muted)
                    } else if integration.state == .working, let holds = integration.holds, !holds.isEmpty {
                        Text(holds).font(Brand.sans(Brand.TextSize.line)).foregroundStyle(Brand.muted)
                    }
                }
                Spacer(minLength: Brand.Size.minimumGap)
                bridgeControl(integration, isExpanded: isExpanded).padding(.top, Brand.Spacing.xs)
            }
            if isExpanded {
                Tile {
                    Sentence(
                        MessagingWords.on(words.methods[integration.network ?? ""] ?? words.methods["other"] ?? ""))
                    PrivacyLine(integration.privacy)
                    Button(words.signIn.next) {
                        expandedNetworkID = nil
                        setup.openNetworkSignIn(integration)
                    }
                    .buttonStyle(CreamButton())
                }
            }
        }
    }

    @ViewBuilder private func bridgeControl(_ integration: Integration, isExpanded: Bool) -> some View {
        switch integration.state {
        case .working:
            Text(words.states.ready).font(Brand.sans(Brand.TextSize.line, Brand.Weight.bold)).foregroundStyle(Brand.ok)
        case .connecting:
            Text(words.states.connecting).font(Brand.sans(Brand.TextSize.line)).foregroundStyle(Brand.muted)
        case .broken, .waitingOnUser, .unknown:
            if integration.needsSignIn == true {
                Chip(words: isExpanded ? words.signIn.close : words.states.signBackIn, small: true) {
                    expandedNetworkID = isExpanded ? nil : integration.id
                }
            } else {
                Chip(
                    words: setup.restartingBridge == integration.id ? words.states.restarting : words.states.restart,
                    small: true
                ) {
                    Task { await setup.restartBridge(integration) }
                }
                .disabled(setup.restartingBridge != nil)
            }
        case .off:
            Chip(words: isExpanded ? words.signIn.close : words.states.connect, small: true) {
                expandedNetworkID = isExpanded ? nil : integration.id
            }
        }
    }
}
