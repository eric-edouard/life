import LifeNavigation
import LifeUI
import LifeWire
import SwiftUI

/// Compact AI accounts overview at the top of Settings › AI and Settings › Agents: one row each for Memory, Ask Life
/// and Agents (plus Backup when configured), built from the server's sanitized, timestamped `aiOverview` projection.
struct AIAccountsOverviewRows: View {
    let overview: AIAccountsOverview
    let section: String
    @Environment(LifeStore.self) private var life
    @State private var isOpening = false
    @State private var failure: String?

    var body: some View {
        Part(title: "AI accounts") {
            RowGroup {
                memoryRow
                askLifeRow
                agentsRow
                if let backup = overview.backup {
                    Row(title: "Backup", detail: backup) { EmptyView() }
                }
            }
        }
        if let failure {
            Text(failure).font(.line).foregroundStyle(Palette.flag)
        }
    }

    @ViewBuilder private var memoryRow: some View {
        let row = Row(title: "Memory", detail: memoryDetail) {
            RowValue(text: overview.memory.provider)
        }
        if section == "agents" {
            NavigationLink(value: SettingsPath.section("ai")) { row }
                .buttonStyle(.groupedRow())
        } else {
            row
        }
    }

    @ViewBuilder private var askLifeRow: some View {
        let row = Row(title: "Ask Life", detail: askLifeDetail) {
            if overview.askLife.hasNoAccount == true, section == "agents" {
                RowButton(title: "AI accounts", isBusy: isOpening) { openComputerAccounts() }
                    .disabled(life.isOutOfReach)
            } else {
                RowValue(text: overview.askLife.effective)
            }
        }
        if section == "ai" {
            NavigationLink(value: SettingsPath.section("agents")) { row }
                .buttonStyle(.groupedRow())
        } else {
            row
        }
    }

    @ViewBuilder private var agentsRow: some View {
        let row = Row(title: "Agents", detail: agentsDetail) {
            RowValue(text: overview.agents.effective)
        }
        if section == "ai" {
            NavigationLink(value: SettingsPath.section("agents")) { row }
                .buttonStyle(.groupedRow())
        } else {
            row
        }
    }

    private var memoryDetail: String? {
        overview.memory.status
    }

    private var askLifeDetail: String? {
        var parts: [String] = []
        if section == "agents" || overview.askLife.source == .handOver || overview.askLife.hasNoAccount == true {
            parts.append("Configured: \(overview.askLife.configured)")
        }
        if let sw = overview.askLife.switch {
            let prefix =
                sw.status == .failed
                ? "Switch to \(sw.target) failed: "
                : "Pending switch to \(sw.target): "
            parts.append(prefix + sw.reason)
        }
        if let status = overview.askLife.status {
            parts.append(status)
        }
        return parts.isEmpty ? nil : parts.joined(separator: " ")
    }

    private var agentsDetail: String? {
        overview.agents.status ?? overview.agents.configured
    }

    private func openComputerAccounts() {
        (isOpening, failure) = (true, nil)
        Task {
            failure = await life.openMacSetupStep("agents")
            isOpening = false
        }
    }
}
