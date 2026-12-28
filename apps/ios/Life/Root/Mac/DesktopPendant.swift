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
    private var reports = PendantReports()
    var isHostAway: Bool { reports.isHostAway }
    private(set) var facts: ReportedPendant.Facts?
    private(set) var refreshTick = 0
    private(set) var pairing: PairedLife?

    var status: PendantButtonStatus { .init(isRecording: facts?.isRecording, isListening: false) }

    func follow(_ next: PairedLife?, visible: Bool) async {
        if next != pairing {
            client = nil
            reports = PendantReports()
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
            facts = reports.facts(at: .now)
            if let client {
                let nextReports = await reports.refreshed(from: client)
                guard !Task.isCancelled else { return }
                reports = nextReports
                facts = reports.facts(at: .now)
                refreshTick += 1
            }
            try? await Task.sleep(for: .seconds(5))
        }
    }
}

struct ReportedPendantView: View {
    @Environment(DesktopPendant.self) private var pendant
    @Environment(ReadStore<SettingsView>.self) private var settings
    @Environment(LifeSettingsActions.self) private var settingsActions
    @Environment(Toasts.self) private var toasts: Toasts?
    @Environment(\.scenePhase) private var phase
    @Environment(\.isTopLayer) private var isTopLayer
    @State private var latest: LatestTurns?

    @State private var health = PullHealth()

    private var isAway: Bool { pendant.isHostAway || health.isEstablished }

    private var needsSettingsRefresh: Bool {
        guard !isAway else { return false }
        if case .loaded = settings[""].shown() { return false }
        return true
    }

    private var heyLife: String {
        guard !isAway, case .loaded(let view) = settings[""].shown(),
            let enabled = view.setting(SettingsMap.heyLife)?.value.isOn
        else { return HeyLifeSetup.Step.unread.line }
        return enabled ? "On" : "Off"
    }

    var body: some View {
        let facts = pendant.facts
        PendantScreen(
            isOn: pendant.status == .recording, isFlag: false, line: line,
            latest: isAway ? latest?.withoutProgress : latest,
            isVoiceServerReachable: !isAway,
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
                SettingsFactRow(title: "Hey Life", detail: heyLife)
            }
            .padding(.top, Metrics.Spacing.s)
        } details: {
            if isAway, toasts?.stack.holds(.connection) != true {
                Text(HeyLifeSetup.Step.computerAway.line).font(.line).foregroundStyle(Palette.muted)
            }
        }
        .navigationBarTitleDisplayMode(.inline)
        .toolbarBackground(.hidden, for: .navigationBar)
        .accessibilityIdentifier("pendant.sheet")
        .task(id: isAway) { if !isAway { await settingsActions.refreshSettings() } }
        .task(id: pendant.refreshTick) {
            guard needsSettingsRefresh else { return }
            await settingsActions.refreshSettings()
        }
        .onChange(of: pendant.pairing) {
            latest = nil
            health = PullHealth()
        }
        .task(id: isTopLayer && phase != .background && pendant.client != nil ? pendant.pairing : nil) {
            await followLatestTurns()
        }
    }

    private func followLatestTurns() async {
        guard isTopLayer, phase != .background, let client = pendant.client else { return }
        while !Task.isCancelled {
            do {
                let words = try await client.latestTurns()
                guard !Task.isCancelled else { return }
                latest = words
                health.succeeded()
            } catch {
                guard !Task.isCancelled else { return }
                health.failed(error)
            }
            try? await Task.sleep(for: .seconds(2))
        }
    }

    private var line: String {
        guard let facts = pendant.facts, let recorded = facts.lastRecording else { return "Recording status unknown" }
        if facts.isRecording != nil { return recorded ? pendantRecordingLine(since: facts.since) : "Not recording" }
        return recorded ? "Was recording at \(facts.at.moment)" : "Wasn’t recording at \(facts.at.moment)"
    }
}
