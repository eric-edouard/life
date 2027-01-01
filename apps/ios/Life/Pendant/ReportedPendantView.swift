import Incidents
import LifeNavigation
import LifeReadState
import LifeTransport
import LifeUI
import LifeWire
import ServerAPI
import SwiftUI

/// Shared pendant page when another paired phone holds the pendant (and on Mac).
struct ReportedPendantView: View {
    @Environment(ReportedPendantStore.self) private var pendant
    @Environment(LifeReachability.self) private var reachability: LifeReachability?
    @Environment(ReadStore<SettingsView>.self) private var settings
    @Environment(LifeSettingsActions.self) private var settingsActions
    @Environment(OnboardingStore.self) private var onboarding: OnboardingStore?
    @Environment(OutsideThreadDoor.self) private var door: OutsideThreadDoor?
    @Environment(Toasts.self) private var toasts: Toasts?
    @Environment(\.scenePhase) private var phase
    @Environment(\.isTopLayer) private var isTopLayer
    @State private var latest: LatestTurns?
    @State private var health = PullHealth()
    @State private var isPreview = false
    @State private var zoomScope = UUID()

    init(latest: LatestTurns? = nil, isPreview: Bool = false) {
        _latest = State(initialValue: latest)
        _isPreview = State(initialValue: isPreview)
    }

    private var isAway: Bool {
        pendant.isHostAway || health.isEstablished || reachability?.isOutOfReach == true
    }

    private var outOfReachLine: String {
        reachability?.whyOutOfReach ?? pendant.outOfReachReason ?? MCPError.unreachable.reason
    }

    private var needsSettingsRefresh: Bool {
        guard !isAway else { return false }
        if case .loaded = settings[""].shown() { return false }
        return true
    }

    private var heyLife: String? {
        guard !isAway, case .loaded(let view) = settings[""].shown(),
            let enabled = view.setting(SettingsMap.heyLife)?.value.isOn
        else { return nil }
        return enabled ? "On" : "Off"
    }

    /// Whose phone holds it, under its state.
    private func linked(canPair: Bool) -> String? {
        pendant.reported.map {
            canPair && onboarding?.record.hasNoPendant == true
                ? $0.stillLinkedLine(for: pendant.viewer) : $0.linkedLine(for: pendant.viewer)
        }
    }

    private var canPollStatus: Bool {
        phase == .active || (PhoneServices.pollsPendantWhileInactive && phase != .background)
    }

    var body: some View {
        let facts = pendant.facts(at: .now, isHostAway: isAway)
        let pairTitle = ReportedPendant.pairHereTitle(for: pendant.viewer)
        let heyLifeDetail = heyLife
        PendantScreen(
            isOn: facts?.isRecording == true,
            headline: ReportedPendant.stateLine(facts: facts), isFlag: false, line: linked(canPair: pairTitle != nil),
            latest: isAway ? latest?.withoutProgress : latest,
            isVoiceServerReachable: !isAway,
            allowsVoiceConfirmation: false
        ) {
            if isAway, toasts?.stack.holds(.connection) != true {
                Text(outOfReachLine)
                    .font(.line).foregroundStyle(Palette.muted).multilineTextAlignment(.center)
                    .accessibilityIdentifier("pendant.outOfReach")
            }
            if let facts, let level = facts.battery {
                BatteryLine(
                    battery: .init(
                        percent: level, isCurrent: facts.isBatteryCurrent,
                        charge: facts.charge, isLow: facts.isLow, at: facts.batteryAt))
                if facts.isLow { Text("Charge it soon.").font(.bodyStrong).foregroundStyle(Palette.flag) }
            } else {
                Text("Battery unknown").font(.line).foregroundStyle(Palette.muted)
            }
            if let pairTitle {
                let source = zoomID(zoomScope, "pair")
                Button(pairTitle) { door?.open(.pendantPair, zoom: .from(source)) }
                    .buttonStyle(.pill(.filled)).pageZoomSource(source)
                    .accessibilityIdentifier("pendant.pairHere")
                    .padding(.top, Metrics.Spacing.s)
            }
        } details: {
            EmptyView()
        } rows: {
            PendantSettingsRows(place: pendant.reported.map { .elsewhere($0) } ?? .none, heyLife: heyLifeDetail)
            if pendant.reported != nil, pairTitle != nil, let onboarding, !onboarding.record.hasNoPendant {
                Button("I don’t use one") { onboarding.setNoPendant(true) }
                    .buttonStyle(.pill(.quiet)).frame(maxWidth: .infinity)
                    .accessibilityIdentifier("pendant.settings.noPendant")
            }
        }
        .navigationBarTitleDisplayMode(.inline)
        .toolbarBackground(.hidden, for: .navigationBar)
        .accessibilityIdentifier("pendant.sheet")
        .task(id: isPreview ? nil : isAway) {
            guard !isPreview, !isAway else { return }
            await settingsActions.refreshSettings()
        }
        .task(id: isPreview ? -1 : pendant.refreshTick) {
            guard !isPreview, needsSettingsRefresh else { return }
            await settingsActions.refreshSettings()
        }
        .onChange(of: pendant.pairing) {
            latest = nil
            health = PullHealth()
        }
        .task(id: !isPreview && isTopLayer && canPollStatus ? pendant.pairing : nil) {
            guard !isPreview, isTopLayer, canPollStatus else { return }
            await pendant.follow(pendant.pairing, isConnectedHere: false, visible: true)
        }
        .task(id: !isPreview && isTopLayer && phase != .background && pendant.client != nil ? pendant.pairing : nil) {
            await followLatestTurns()
        }
    }

    private static let turnsPollEvery: Duration = .seconds(2)

    private func followLatestTurns() async {
        guard !isPreview, isTopLayer, phase != .background, let client = pendant.client else { return }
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
            try? await Task.sleep(for: Self.turnsPollEvery)
        }
    }
}
