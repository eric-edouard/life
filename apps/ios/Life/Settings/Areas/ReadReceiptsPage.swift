import LifeMessaging
import LifeNavigation
import LifeUI
import LifeWire
import SwiftUI

/// What people see of him in each messaging app: that he read, that he types.
struct ReadReceiptsPage: View {
    @Environment(MessagingStore.self) private var messaging

    var body: some View {
        let list = messaging.list
        SettingsPageScaffold(title: "Read receipts and typing", question: "What can people see?", ask: .privacy) {
            if let networks = list.read.value?.networkReach {
                ReceiptsTable(networks: networks)
            } else {
                ReadWait(state: list.read)
            }
        }
        .task { await list.refresh() }
    }
}

private struct ReceiptsTable: View {
    let networks: [ListedReach]
    @Environment(LifeStore.self) private var life
    @Environment(MessagingStore.self) private var messaging
    @ScaledMetric(relativeTo: .footnote) private var column = Metrics.Settings.switchColumn

    var body: some View {
        if networks.isEmpty {
            Text("Connect a messaging app first.").font(.titleLight).foregroundStyle(Palette.muted)
        } else {
            Grid(alignment: .leading, horizontalSpacing: Metrics.Spacing.s, verticalSpacing: Metrics.Spacing.s) {
                GridRow {
                    Text(verbatim: "")
                    Text("Read").frame(minWidth: column)
                    Text("Typing").frame(minWidth: column)
                }
                .font(.lineStrong).foregroundStyle(Palette.muted).accessibilityHidden(true)
                ForEach(networks, id: \.source, content: row)
            }
            .disabled(life.isOutOfReach)
            SettingsAside(
                text: networks.allSatisfy { network in ChatSignal.allCases.allSatisfy { network.takes[$0] } }
                    ? "On means people can see it in that app."
                    : "On means people can see it in that app. An app without a switch doesn’t offer it.")
        }
    }

    @ViewBuilder private func row(_ network: ListedReach) -> some View {
        let list = messaging.list
        GridRow {
            Text(network.label).font(.rowTitle).foregroundStyle(Palette.fg)
                .frame(maxWidth: .infinity, minHeight: Metrics.tapTarget, alignment: .leading)
            ForEach(ChatSignal.allCases, id: \.self) { signal in
                Group {
                    if network.takes[signal] {
                        RowSwitch(
                            title: "\(signal == .typing ? "Typing" : "Read receipts") in \(network.label)",
                            isOn: list.isOn(signal, in: network)
                        ) { isOn in Task { await list.changeSignal(signal, on: isOn, source: network.source) } }
                    } else {
                        Text(verbatim: "").accessibilityHidden(true)
                    }
                }
                .frame(minWidth: column)
            }
        }
        ForEach(ChatSignal.allCases, id: \.self) { signal in
            if let refusal = list.refusal(.signal(network.source, signal)) {
                Text(refusal).font(.line).foregroundStyle(Palette.flag).gridCellColumns(3)
            }
        }
    }
}

#if DEBUG
    #Preview("Receipts") { PrivacyPreview { ReceiptsTable(networks: PrivacySample.networks) } }
    #Preview("Receipts, no app") { PrivacyPreview { ReceiptsTable(networks: []) } }
    #Preview("Receipts, unknown") { PrivacyPreview(.unknown) { ReadReceiptsPage() } }
#endif
