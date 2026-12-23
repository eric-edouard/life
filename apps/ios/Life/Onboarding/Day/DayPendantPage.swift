import Capture
import CaptureTypes
import Incidents
import LifeOnboarding
import LifeUI
import LifeWire
import PendantProtocol
import SwiftUI

/// The pendant, found, paired and updated from here. What it says and when is `PendantPairing`'s; this page only draws
/// it. Leaving it for later is never "I have no pendant".
struct DayPendantPage: View {
    let isLit: Bool
    let leave: (DayLeave) -> Void
    @Environment(OnboardingStore.self) private var onboarding
    @Environment(CaptureStore.self) private var capture
    @State private var kind: DeviceKind?
    @State private var attemptedKind: DeviceKind?
    @State private var pairingSince: Date?
    @State private var hasGivenUp = false
    @State private var isStarting = false
    @State private var showsLights = false

    private var name: String { kind == .limitless ? "Limitless" : "Omi" }

    private var failure: PendantPairing.Failure? {
        .of(
            connection: capture.shown.connection, hasCaughtUp: true, hasGivenUp: hasGivenUp,
            kind: capture.shown.deviceKind, firmwareRevision: capture.shown.firmwareRevision)
    }

    /// Paired with this phone is enough to go on: the first sync downloads all the pendant already holds, which can be
    /// hours of audio over Bluetooth, and carries on in the background (the Pendant screen shows it).
    private var pairing: PendantPairing {
        // An Omi updating first is found and connected, not paired yet: pairing goes on once it is done.
        if capture.omiUpdate.holdsPairing { return .pairing }
        // A missed scan has no discovered model. Use the one selected on this screen.
        if let kind, let help = failure?.setupHelp(for: kind) { return .failed(help) }
        return .of(
            connection: capture.shown.connection, hasCaughtUp: true, hasGivenUp: hasGivenUp,
            kind: capture.shown.deviceKind, firmwareRevision: capture.shown.firmwareRevision,
            modelNumber: capture.shown.modelNumber)
    }

    private var display: PendantPairing.SetupDisplay {
        PendantPairing.SetupDisplay(
            hasStarted: pairingSince != nil || hasGivenUp, isAllowed: isLit, hasFailure: failure != nil,
            holdsPairing: capture.omiUpdate.holdsPairing, hasActiveUpdate: capture.omiUpdate.isActiveAtSetup)
    }

    private var isConnected: Bool { isLit && !capture.omiUpdate.isActiveAtSetup }

    var body: some View {
        ZStack {
            if isConnected {
                connected.transition(Motion.fade)
            } else if kind == nil, !capture.omiUpdate.isActiveAtSetup {
                which.transition(Motion.fade)
            } else {
                finding.transition(Motion.fade)
            }
        }
        .motion(Motion.onboardingStep, value: isConnected)
        .motion(Motion.onboardingStep, value: kind)
        .onChange(of: pairing) { _, pairing in
            switch pairing {
            case .paired:
                pairingSince = nil
            case .failed:
                if let failure { onboarding.reporter.failed(failure) }
            default: break
            }
        }
        // Not while its firmware updates: the update bounds its own waits (`OmiUpdateRun`).
        .onChange(of: PendantPairing.waitsForBluetooth(capture.shown.connection)) { _, isWaiting in
            if isWaiting { hasGivenUp = false }
        }
        .givesUpPairing(
            since: capture.omiUpdate.holdsPairing || PendantPairing.waitsForBluetooth(capture.shown.connection)
                ? nil : pairingSince, phase: { pairing }, hasGivenUp: $hasGivenUp
        )
        .onDisappear { capture.leavePairing() }
    }

    private var which: some View {
        DayPage(title: "Do you wear a pendant?", lead: "It hears your day, so you never take notes.") {
            PendantPicture(isHanging: true).frame(maxWidth: Metrics.Settings.finishLaptop / 2)
        } middle: {
            HStack(spacing: Metrics.Spacing.s) {
                pick("Omi", "The round one", .omi)
                pick("Limitless", "The small square one", .limitless)
            }
        } foot: {
            Button("I don’t have one") {
                onboarding.setNoPendant(true)
                leave(.next)
            }
            .buttonStyle(.pill(.quiet))
            .accessibilityIdentifier(AID.dayQuiet)
        }
    }

    private func pick(_ title: String, _ line: String, _ picked: DeviceKind) -> some View {
        Button {
            kind = picked
            if onboarding.record.hasNoPendant { onboarding.setNoPendant(false) }
            look()
        } label: {
            SettingsRowWords(title: title, detail: line, isFlagged: false)
                .padding(Metrics.Spacing.l)
                .frame(maxWidth: .infinity, minHeight: Metrics.Settings.waitingRow, alignment: .leading)
                .background(Palette.tile, in: .rect(cornerRadius: Metrics.Radius.block))
                .contentShape(.rect)
        }
        .buttonStyle(SpringPressStyle(pressedScale: 0.97))
        .accessibilityIdentifier(AID.dayMoment(picked == .omi ? "omi" : "limitless"))
    }

    private var finding: some View {
        DayPage(title: title, lead: failure == nil ? "Keep it close to this iPhone." : "") {
            PendantPicture(light: failure == nil ? 1 : 0, isHanging: true)
                .frame(maxWidth: Metrics.Settings.finishLaptop / 2)
        } middle: {
            VStack(spacing: Metrics.Spacing.m) {
                if display.showsPairingBox, let kind {
                    PendantPairingBox(
                        name: "Your \(name)", pairing: pairing, battery: nil,
                        waitsForApproval: {
                            if case .pairingPending = capture.shown.connection { true } else { false }
                        }(),
                        checkingBluetooth: capture.shown.connection == .idle, kind: kind, choose: choose,
                        rescan: { Task { await pair(skippingTried: false) } },
                        notThisOne: capture.hasKnownPendant ? nil : { Task { await pair(skippingTried: true) } })
                }
                if display.showsUpdateSection { OmiUpdateSection(isPairing: true) }
                if let kind, failure?.needsBluetoothSettings != true, failure != .bluetoothUnsupported,
                    !capture.omiUpdate.isActiveAtSetup
                {
                    QuietChip(title: showsLights ? "Hide the lights" : "My light looks different") {
                        showsLights.toggle()
                    }
                    .accessibilityIdentifier("pendant.lightGuide.open")
                    if showsLights { LightGuideRows(kind: kind) }
                }
            }
        } foot: {
            // The update's card holds its own button.
            if display.showsPrimaryAction {
                if failure == .bluetoothOff {
                    DayWait(words: "Waiting for Bluetooth. Turn it on in Settings.")
                } else if failure?.needsBluetoothSettings == true || onboarding.status(.pendant) == .off {
                    DayButton(title: "Open iPhone Settings") { openAppSettings() }
                } else if failure != nil {
                    DayButton(title: failure?.missedScan == true ? "Look again" : "Try again", isBusy: isStarting) {
                        look()
                    }
                } else if pairingSince == nil {
                    // Bluetooth was just allowed in iPhone Settings, or iPhone is asking now.
                    DayButton(title: "Look for it", isBusy: isStarting) { look() }
                }
                if !capture.omiUpdate.state.isRunning, failure != nil {
                    DayQuiet(title: "It’s another model") {
                        capture.leavePairing()
                        (kind, pairingSince, hasGivenUp) = (nil, nil, false)
                    }
                }
            }
        }
    }

    private var title: String {
        if capture.omiUpdate.isActiveAtSetup { return "One quick update first" }
        if failure != nil { return "Not connected yet" }
        return switch pairing {
        case .choosing: "Which one is yours?"
        case .pairing: "Found one"
        default: "Looking for your \(name)"
        }
    }

    private var connected: some View {
        DayPage(
            title: "Your pendant is connected",
            lead: CaptureStore.pairedKind == .limitless
                ? "Older recordings arrive in the background."
                : "Older recordings arrive in the background. A red light between syncs is normal."
        ) {
            PendantPicture(light: 1, isHanging: true).frame(maxWidth: Metrics.Settings.finishLaptop / 2)
        } foot: {
            DayButton(title: "Next") { leave(.next) }
        }
    }

    /// Bluetooth's own question first, then the search.
    private func look() {
        guard !isStarting else { return }
        isStarting = true
        Task {
            await onboarding.allow(.pendant, pick: 0)
            if onboarding.permissions.bluetooth != .off { await pair(skippingTried: false) }
            isStarting = false
        }
    }

    /// Looks for the model he picked, alone: an Omi and a Limitless nearby never make him choose.
    private func pair(skippingTried: Bool) async {
        guard let kind else { return }
        let changed = attemptedKind != nil && kind != attemptedKind && !capture.hasKnownPendant
        let retry = !changed && !skippingTried && failure == .didNotPair ? capture.shown.connection.peripheral : nil
        attemptedKind = kind
        hasGivenUp = false
        await capture.discoverPendant(kind: kind, skippingTried: skippingTried || changed, retrying: retry) {
            pairingSince = .now
            onboarding.reporter.pairingBegan(kind)
        }
    }

    /// His pick among several heard: the wait for it to pair starts now.
    private func choose(_ pendant: DiscoveredPendant) {
        if case .choosing(let heard) = capture.shown.connection {
            onboarding.reporter.chose(isClosest: heard.first?.id == pendant.id)
        }
        hasGivenUp = false
        pairingSince = .now
        Task { await capture.choosePendant(pendant.id) }
    }
}
