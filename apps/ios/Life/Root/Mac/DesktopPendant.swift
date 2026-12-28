import Incidents
import LifeNavigation
import LifeReadState
import LifeTransport
import LifeUI
import LifeWire
import ServerAPI
import SwiftUI

/// The Mac reads through its own Life session. There is no phone pairing or capture service here.
@Observable @MainActor final class DesktopPendant {
    private(set) var client: ServerClient?
    private var report: ReportedPendant?
    private(set) var facts: ReportedPendant.Facts?
    private var pairing: PairedLife?

    var status: PendantButtonStatus { .init(isRecording: facts?.isRecording, isListening: false) }

    func follow(_ next: PairedLife?, visible: Bool) async {
        if next != pairing {
            client = nil
            report = nil
            facts = nil
            pairing = next
        }
        guard visible, let next else { return }
        while !Task.isCancelled {
            if client == nil, let endpoint = try? await LifeStore.sharedSession.pairing(for: next.target) {
                guard !Task.isCancelled else { return }
                client = .pinned(
                    .init(server: endpoint.origin.appending(path: "voice"), macLink: endpoint.macLink),
                    life: LifeStore.sharedSession)
            }
            facts = report?.facts(at: .now)
            if let client {
                let nextReport = await client.reportedPendant(keeping: report)
                guard !Task.isCancelled else { return }
                report = nextReport
                facts = report?.facts(at: .now)
            }
            try? await Task.sleep(for: .seconds(5))
        }
    }
}

struct ReportedPendantView: View {
    @Environment(DesktopPendant.self) private var pendant
    @Environment(LifeStore.self) private var life
    @Environment(\.scenePhase) private var phase
    @Environment(\.isTopLayer) private var isTopLayer
    @State private var latest: LatestTurns?

    var body: some View {
        let facts = pendant.facts
        let isOn = life.settings.value?.setting(SettingsMap.heyLife)?.value.isOn
        PendantScreen(
            isOn: pendant.status == .recording, isFlag: false, line: line, latest: latest,
            allowsVoiceConfirmation: false
        ) {
            if let facts, let level = facts.battery {
                BatteryLine(
                    battery: .init(
                        percent: level, isCurrent: facts.isBatteryCurrent,
                        charge: facts.charge, isLow: facts.isLow, at: facts.batteryAt))
                if facts.isLow { Text("Charge it soon.").font(.bodyStrong).foregroundStyle(Palette.flag) }
            } else {
                Text("Battery unknown").font(.line).foregroundStyle(Palette.muted)
            }
            Text("Manage your pendant and sync recordings in Life on your phone.")
                .font(.line).foregroundStyle(Palette.muted).multilineTextAlignment(.center)
            SettingsBlock {
                SettingsFactRow(title: "Hey Life", detail: isOn.map { $0 ? "On" : "Off" } ?? "Unknown right now")
            }
            .padding(.top, Metrics.Spacing.s)
        } details: {
            EmptyView()
        }
        .navigationBarTitleDisplayMode(.inline)
        .toolbarBackground(.hidden, for: .navigationBar)
        .accessibilityIdentifier("pendant.sheet")
        .task { await life.refreshSettings() }
        .onChange(of: life.pairedLife) { latest = nil }
        .task(id: isTopLayer && phase != .background && pendant.client != nil ? life.pairedLife : nil) {
            await followLatestTurns()
        }
    }

    private func followLatestTurns() async {
        guard isTopLayer, phase != .background, let client = pendant.client else { return }
        while !Task.isCancelled {
            if let words = try? await client.latestTurns(), !Task.isCancelled { latest = words }
            try? await Task.sleep(for: .seconds(2))
        }
    }

    private var line: String {
        guard let facts = pendant.facts, let recorded = facts.lastRecording else { return "Recording status unknown" }
        if facts.isRecording != nil { return recorded ? pendantRecordingLine(since: facts.since) : "Not recording" }
        return recorded ? "Was recording at \(facts.at.moment)" : "Wasn’t recording at \(facts.at.moment)"
    }
}
