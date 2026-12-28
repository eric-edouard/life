import LifeNavigation
import LifeUI
import LifeWire
import SwiftUI

struct DesktopSettings: View {
    @Environment(OutsideThreadDoor.self) private var door
    let pairing: PairedLife?
    let read: (PairingTarget) async -> LiveFlow?
    @Environment(LifeSettingsActions.self) private var actions
    private let areas: [SettingsArea] = [.computer, .interruptions, .automation, .aiUsage, .privacy, .security]

    private var selection: SettingsArea? {
        guard let index = door.settingsHomeIndex,
            case .settingsPage(.area(let area)) = door.path(of: door.selectedTab).dropFirst(index + 1).first?.what
        else { return nil }
        return area
    }

    var body: some View {
        SettingsPageScaffold(title: "Settings", ask: .home) {
            FlowMap(pairing: pairing, read: read).id(pairing?.generation)
            VStack(spacing: Metrics.Spacing.xs) {
                ForEach(areas, id: \.self) { area in
                    Button {
                        door.prepareListSelection()
                        door.openSettings(.area(area), zoom: .system)
                    } label: {
                        HStack {
                            Text(area.title)
                            Spacer()
                            Glyph(.open)
                        }
                        .padding(.horizontal, Metrics.Spacing.m)
                        .frame(minHeight: Metrics.tapTarget)
                        .background(selection == area ? Palette.tint : Palette.wash, in: .rect(cornerRadius: 12))
                    }
                    .buttonStyle(.plain)
                    .hoverEffect(.highlight)
                }
            }
            .padding(.top, Metrics.Spacing.l)
        }
        .task { await actions.refreshSettings() }
    }
}

private struct FlowMap: View {
    let pairing: PairedLife?
    let read: (PairingTarget) async -> LiveFlow?
    @Environment(\.scenePhase) private var phase
    @State private var flow: LiveFlow?
    @State private var failed = false

    var body: some View {
        VStack(alignment: .leading, spacing: Metrics.Spacing.m) {
            if failed {
                Text("Live activity is unavailable. Trying again shortly.").foregroundStyle(Palette.muted)
            }
            if let flow {
                group("Sources", flow.sources, helper: flow.satellite?.name)
                group("Computer", [flow.computer], helper: nil)
                if let helper = flow.satellite {
                    Text("\(helper.name) · \(helper.health == .ok ? "Working" : helper.health.rawValue.capitalized)")
                        .font(.meta)
                }
                group("Life", flow.life, helper: nil)
            } else if !failed {
                PageLoading().frame(height: Metrics.listRow)
            }
        }
        .task(id: phase == .active ? pairing : nil) { await refreshFlow() }
    }

    private func refreshFlow() async {
        guard phase == .active else { return }
        guard let paired = pairing else {
            failed = true
            return
        }
        while !Task.isCancelled {
            let next = await read(paired.target)
            guard !Task.isCancelled, pairing == paired else { return }
            failed = next == nil
            if let next { flow = next }
            try? await Task.sleep(for: .seconds(15))
        }
    }

    private func group(_ title: String, _ nodes: [LiveFlow.Node], helper: String?) -> some View {
        VStack(alignment: .leading, spacing: Metrics.Spacing.s) {
            Caps(title)
            let groups = Dictionary(grouping: nodes, by: \.group)
            ForEach(groups.keys.sorted(), id: \.self) { place in
                LazyVGrid(columns: [GridItem(.adaptive(minimum: 146), alignment: .leading)]) {
                    ForEach(Array((groups[place] ?? []).enumerated()), id: \.offset) { _, node in
                        VStack(alignment: .leading, spacing: Metrics.Spacing.xs) {
                            HStack {
                                Text(node.name)
                                Spacer()
                                Text(node.arrived.formatted()).monospacedDigit()
                            }
                            Text(status(node, helper: helper)).font(.meta)
                                .foregroundStyle(node.health == .broken ? Palette.flag : Palette.muted)
                        }
                        .padding(Metrics.Spacing.s)
                        .background(Palette.paper, in: .rect(cornerRadius: 12))
                    }
                }
            }
        }
    }

    private func status(_ node: LiveFlow.Node, helper: String?) -> String {
        let health: String =
            switch node.health {
            case .ok: "Working"
            case .off: "Off"
            case .connecting: "Connecting"
            case .broken: "Needs attention"
            case .unknown: "Unknown"
            }
        guard let helper else { return health }
        if node.hostOnly { return "\(health) · Main computer only" }
        return node.collectedOn == .satellite ? "\(health) · \(helper)" : health
    }
}

extension SettingsPageView {
    @ViewBuilder func destinationContent<Content: View>(@ViewBuilder shared: () -> Content) -> some View {
        switch page {
        case .area(.computer):
            SettingsPageScaffold(title: SettingsArea.computer.title, ask: .computer) {
                ComputerRows(screenWindows: nil)
            }
        case .more(.pendant), .area(.pendant), .phone(.phoneBackup), .phone(.permissions),
            .ownerVoice, .ownerVoiceRecording, .ownerVoicePractice:
            SettingsPageScaffold(title: "On your phone") {
                Text("Open Life on your phone to change this setting.")
            }
        default: shared()
        }
    }
}
