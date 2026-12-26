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
                Lead(words.lead)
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
                        turnOff: { turnAutomationOff() },
                        openPermissions: { row in setup.openPermissions(row: row) }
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
                    Text(MessagingWords.on(words.methods[integration.network ?? ""] ?? words.methods["other"] ?? ""))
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

    @ViewBuilder private func bridgeControl(_ integration: Integration) -> some View {
        switch integration.state {
        case .working:
            Text(words.states.ready).font(Brand.sans(Brand.TextSize.line, Brand.Weight.bold)).foregroundStyle(Brand.ok)
        case .connecting:
            Text(words.states.connecting).font(Brand.sans(Brand.TextSize.line)).foregroundStyle(Brand.muted)
        case .broken, .waitingOnUser, .unknown:
            if integration.needsSignIn == true {
                Chip(words: words.states.signBackIn, small: true) { setup.openNetworkSignIn(integration) }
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
            Chip(words: words.states.connect, small: true) { setup.openNetworkSignIn(integration) }
        }
    }
}
