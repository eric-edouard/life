import LifeReadState
import LifeTransport
import LifeUI
import LifeWire
import SwiftUI

struct SettingsUpdateCard: View {
    let updates: HostUpdates
    let life: LifeStore
    let openUpdates: () -> Void

    static func noticeTitle(for updates: HostUpdates) -> String? {
        if updates.isInProgress { return "Updating your computer" }
        if updates.needsRecoveryAttention { return "Update needs attention" }
        if updates.hasComputerUpdateAvailable {
            if let target = updates.status?.target { return "Life \(target) is ready" }
            return "Update available"
        }
        if updates.needsPhoneUpdate { return "Update Life on this \(DestinationCopy.device)" }
        return nil
    }

    private var title: String {
        Self.noticeTitle(for: updates) ?? "Update available"
    }

    private var detail: String {
        if updates.isInProgress { return "Life restarts there and comes back by itself." }
        if updates.needsRecoveryAttention { return "Open Updates to see what happened." }
        if updates.canChoose {
            return updates.status?.downloaded == true
                ? "Already downloaded on your computer. Life restarts to install it."
                : "On your computer. Life restarts to install it."
        }
        if updates.needsPhoneUpdate { return "On this \(DestinationCopy.device)." }
        return "On your computer."
    }

    var body: some View {
        VStack(alignment: .leading, spacing: Metrics.Spacing.m) {
            Button(action: openUpdates) {
                VStack(alignment: .leading, spacing: Metrics.Spacing.xs) {
                    Text(title)
                        .font(.rowTitle)
                        .foregroundStyle(updates.needsRecoveryAttention ? Palette.flag : Palette.fg)
                    Text(detail)
                        .font(.line)
                        .foregroundStyle(Palette.muted)
                        .fixedSize(horizontal: false, vertical: true)
                }
                .frame(maxWidth: .infinity, alignment: .leading)
                .contentShape(.rect)
            }
            .buttonStyle(.plain)

            if updates.canChoose, let status = updates.status, let paired = life.pairedLife,
                let exchange = life.hostExchange
            {
                HStack(spacing: Metrics.Spacing.s) {
                    ActionPill(title: "Update") {
                        choose(.update, status: status, paired: paired, exchange: exchange)
                    }
                    if status.deferred != true {
                        ActionPill(title: UICopy.later, isFilled: false) {
                            choose(.later, status: status, paired: paired, exchange: exchange)
                        }
                    }
                }
            } else {
                ActionPill(title: updates.needsRecoveryAttention ? "Review" : "Open", isFilled: false) {
                    openUpdates()
                }
            }
        }
        .padding(Metrics.Spacing.l)
        .background(Palette.tile, in: .rect(cornerRadius: Metrics.Settings.tileRadius))
    }

    private func choose(
        _ action: HostUpdate.Action, status: HostUpdate, paired: PairedLife, exchange: @escaping HostUpdates.Exchange
    ) {
        Task { await updates.choose(action, status: status, for: paired, exchange: exchange) }
    }
}

/// Variant B in-chat update row bound to live `HostUpdates` state (26 Dec 2026 pick).
