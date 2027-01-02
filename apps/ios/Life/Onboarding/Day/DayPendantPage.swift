import Capture
import CaptureTypes
import Incidents
import LifeOnboarding
import LifeUI
import LifeWire
import PendantProtocol
import ServerAPI
import SwiftUI

/// The pendant, found, paired and updated from here. What it says and when is `PendantPairing`'s; this page only draws
/// it. Leaving it for later is never "I have no pendant".
struct DayPendantPage: View {
    let isLit: Bool
    let leave: (DayLeave) -> Void
    @Environment(OnboardingStore.self) private var onboarding
    @Environment(CaptureStore.self) private var capture
    @Environment(ReportedPendantStore.self) private var reported: ReportedPendantStore?
    @State private var kind: DeviceKind?
    @State private var attemptedKind: DeviceKind?
    @State private var pairingSince: Date?
    @State private var hasGivenUp = false
    @State private var isStarting = false
    @State private var showsLights = false
    @State private var wantsPairHere = false
    /// Freeing it from another phone first.
    @State private var isFreeing = false

    private var name: String { kind == .limitless ? "Limitless" : "Omi" }

    private var failure: PendantPairing.Failure? {
        .of(
            connection: capture.shown.connection, found: capture.shown.foundPendant, hasCaughtUp: true,
            hasGivenUp: hasGivenUp,
            kind: capture.shown.deviceKind, firmwareRevision: capture.shown.firmwareRevision,
            isBluetoothRestricted: capture.isBluetoothRestricted)
    }

    /// Paired with this phone is enough to go on: the first sync downloads all the pendant already holds, which can be
    /// hours of audio over Bluetooth, and carries on in the background (the Pendant screen shows it).
    private var pairing: PendantPairing {
        // An Omi updating first is found and connected, not paired yet: pairing goes on once it is done.
        if capture.omiUpdate.holdsPairing { return .pairing }
        // A missed scan has no discovered model. Use the one selected on this screen.
        if let kind, let help = failure?.setupHelp(for: kind) { return .failed(help) }
        return .of(
            connection: capture.shown.connection, found: capture.shown.foundPendant, hasCaughtUp: true,
            hasGivenUp: hasGivenUp,
            kind: capture.shown.deviceKind, firmwareRevision: capture.shown.firmwareRevision,
            modelNumber: capture.shown.modelNumber, isBluetoothRestricted: capture.isBluetoothRestricted)
    }

    private var display: PendantPairing.SetupDisplay {
        PendantPairing.SetupDisplay(
            hasStarted: pairingSince != nil || hasGivenUp, isAllowed: isLit, hasFailure: failure != nil,
            holdsPairing: capture.omiUpdate.holdsPairing, hasActiveUpdate: capture.omiUpdate.isActiveAtSetup)
    }

    /// This phone knows the pendant and no update holds it: setup goes on, even if its link drops now.
    private var isConnected: Bool { isLit && !capture.omiUpdate.holdsPairing }

    private var elsewhereReport: ReportedPendant? {
        wantsPairHere ? nil : holder
    }

    private var holder: ReportedPendant? {
        guard !capture.hasKnownPendant else { return nil }
        return reported?.place(
            isConnectedHere: capture.isConnectedHere, hasKnownPendant: capture.hasKnownPendant
        ).reported
    }

    var body: some View {
        DaySwap(
            id: mode, value: mode
        ) { mode in
            if mode == 3 {
                FreePendant(
                    kind: kind, elsewhere: holder, canPairAnother: kind == nil,
                    cancel: { (wantsPairHere, isFreeing) = (false, false) }
                ) { model in
                    (kind, isFreeing, isStarting) = (model, false, true)
                }
            } else if mode == 2, let report = elsewhereReport {
                linkedElsewhere(report)
            } else if mode == 1 {
                which
            } else {
                worn
            }
        }
        .onChange(of: pairing) { _, pairing in
            switch pairing {
            case .paired:
                onboarding.reporter.clearUiFailure("pendant_pair")
                pairingSince = nil
                if onboarding.record.hasNoPendant { onboarding.setNoPendant(false) }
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

    private var mode: Int { isFreeing ? 3 : elsewhereReport != nil ? 2 : isPicking ? 1 : 0 }

    private var isPicking: Bool { !isConnected && kind == nil && !capture.omiUpdate.isActiveAtSetup }

    private func linkedElsewhere(_ report: ReportedPendant) -> some View {
        let viewer = reported?.viewer ?? PhoneServices.pendantViewer
        return DayPage(
            title: "Your pendant is ready",
            lead: report.linkedLine(for: viewer)
        ) {
            WornPendantPicture(light: 1, isSquare: false, isConnected: true)
        } foot: {
            DayButton(title: "Next") { leave(.next) }
            DayQuiet(title: ReportedPendant.pairHereTitle(for: viewer) ?? "Move it here") {
                (wantsPairHere, isFreeing) = (true, true)
            }
            DayQuiet(title: "I don’t use one") {
                onboarding.setNoPendant(true)
                leave(.next)
            }
        }
    }

    private var which: some View {
        DayPage(
            title: "Do you wear a pendant?",
            lead: "It hears your day, so you never take notes. You can add one later."
        ) {
            PendantPicks { picked in
                guard let picked else {
                    onboarding.setNoPendant(true)
                    return leave(.next)
                }
                (kind, isStarting) = (picked, true)
            }
        } foot: {
            EmptyView()
        }
    }

    /// Looked for, updated, then connected: one page whose pendant stays, its light telling.
    private var worn: some View {
        DayPage(title: title, lead: lead) {
            WornPendantPicture(
                light: isConnected || failure == nil ? 1 : 0,
                isSquare: (kind ?? CaptureStore.pairedKind) == .limitless, isConnected: isConnected)
        } middle: {
            if !isConnected { help }
        } foot: {
            if isConnected { DayButton(title: "Next") { leave(.next) } } else { ways }
        }
        // The page is in before Bluetooth asks or the search starts, so neither lands on an empty one.
        .task { await lookOnceIn() }
    }

    /// Nothing to choose, approve or mend yet: the page only waits.
    private var isSearching: Bool { pairing == .looking && (isStarting || pairingSince != nil) }

    private var help: some View {
        VStack(spacing: Metrics.Spacing.m) {
            if display.showsPairingBox, !isSearching, let kind {
                PendantPairingBox(
                    name: "Your \(name)", pairing: pairing, battery: nil,
                    waitsForApproval: {
                        if case .pairingPending = capture.shown.connection { true } else { false }
                    }(),
                    checkingBluetooth: capture.shown.connection == .idle, kind: kind, choose: choose,
                    rescan: { Task { await pair(skippingTried: false) } },
                    notThisOne: capture.canRefusePendant ? { Task { await pair(skippingTried: true) } } : nil)
            }
            if display.showsUpdateSection { OmiUpdateSection(isPairing: true) }
            if PendantFreeing.mayHelp(failure, kind: kind) {
                Text(PendantFreeing.stuckHelp).font(.line).foregroundStyle(Palette.muted)
                    .multilineTextAlignment(.center).fixedSize(horizontal: false, vertical: true)
                    .accessibilityIdentifier("pendant.stuckHelp")
            }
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
    }

    @ViewBuilder private var ways: some View {
        // The update's card holds its own button.
        if display.showsPrimaryAction {
            if failure == .bluetoothOff {
                DayWait(words: "Waiting for Bluetooth. Turn it on in Settings.")
            } else if capture.isBluetoothRestricted {
                // The box above says who can allow it: no button here can.
                EmptyView()
            } else if failure?.needsBluetoothSettings == true || onboarding.status(.pendant) == .off {
                DayButton(title: "Open iPhone Settings") { openAppSettings() }
            } else if failure != nil {
                DayButton(title: failure?.missedScan == true ? "Look again" : "Try again", isBusy: isStarting) {
                    onboarding.reporter.uiFailure("pendant_pair", action: "retry")
                    look()
                }
                .onAppear { onboarding.reporter.uiFailure("pendant_pair", action: "shown") }
            } else if isSearching {
                DayWait(words: "Looking")
            } else if pairingSince == nil {
                // Bluetooth was just allowed in iPhone Settings, or iPhone is asking now.
                DayButton(title: "Pair a pendant", isBusy: isStarting) { look() }
            }
            if PendantFreeing.mayHelp(failure, kind: kind) {
                DayQuiet(title: PendantFreeing.offer) {
                    capture.leavePairing()
                    (isFreeing, pairingSince, hasGivenUp) = (true, nil, false)
                }
            }
            if !capture.omiUpdate.state.isRunning, failure != nil {
                DayQuiet(title: "It’s another model") {
                    capture.leavePairing()
                    (kind, pairingSince, hasGivenUp) = (nil, nil, false)
                }
            }
        }
    }

    private var lead: String {
        if !isConnected, isSearching {
            return "Keep it close to this iPhone.\n"
                + (kind == .limitless ? "A steady blue light" : "A red or green light") + " means it’s ready."
        }
        guard isConnected else { return failure == nil ? "Keep it close to this iPhone." : "" }
        return CaptureStore.pairedKind == .limitless
            ? "Older recordings arrive in the background."
            : "Older recordings arrive in the background.\nA red light between syncs is normal."
    }

    private var title: String {
        if isConnected { return "Your pendant is connected" }
        if capture.omiUpdate.isActiveAtSetup { return "One quick update first" }
        if failure != nil { return "Not connected yet" }
        return switch pairing {
        case .choosing: "Which one is yours?"
        case .pairing: "Found one"
        default: "Looking for your \(name)"
        }
    }

    private func lookOnceIn() async {
        guard kind != nil, !isConnected, pairingSince == nil else { return }
        do { try await Task.sleep(for: (Motion.onboardingTimings[.stageSettle] ?? .zero) * 2) } catch { return }
        look()
    }

    /// Bluetooth's own question first, then the search.
    private func look() {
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
