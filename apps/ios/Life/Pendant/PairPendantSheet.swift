import LifeNavigation
import CaptureTypes
import Capture
import Incidents
import LifeReadState
import LifeUI
import LifeWire
import PendantProtocol
import SwiftUI

/// Pairing a pendant as a sheet: it looks nearby, then the checks as they pass (found, paired with this phone), then
/// Paired, or Not paired with the reason. One pendant heard is taken; several ask which one is his (`PendantChoices`),
/// so a neighbour's is never read. The first sync carries on in the background once paired.
struct PairPendantSheet: View {
    @Environment(CaptureStore.self) private var capture
    @Environment(LifeStore.self) private var life: LifeStore?
    @Environment(\.dismiss) private var dismiss

    @State private var startedAt: Date?
    @State private var hasGivenUp = false
    @State private var showsLightGuide = false

    private var connection: ConnectionState { capture.shown.connection }

    private var kind: DeviceKind? { capture.guidanceKind }

    private var failure: PendantPairing.Failure? {
        .of(
            connection: connection, hasCaughtUp: true, hasGivenUp: hasGivenUp,
            kind: capture.shown.deviceKind, firmwareRevision: capture.shown.firmwareRevision)
    }

    private var phase: PendantPairing {
        if capture.omiUpdate.holdsPairing { return .pairing }
        if let kind, let help = failure?.setupHelp(for: kind) { return .failed(help) }
        return .of(
            connection: connection, hasCaughtUp: true, hasGivenUp: hasGivenUp,
            kind: capture.shown.deviceKind, firmwareRevision: capture.shown.firmwareRevision,
            modelNumber: capture.shown.modelNumber)
    }

    var body: some View {
        content
            .faces(phase)
            .sheetScroll {
                SheetHeader(title: title, color: color) { if !capture.omiUpdate.state.isRunning { dismiss() } }
            } buttons: {
                VStack(spacing: Metrics.Spacing.m) {
                    buttons
                    if ![.pairing, .paired].contains(phase) { SkipSetupStep(place: .pairPendant) { dismiss() } }
                }
                .faces(phase)
            }
            .readingWidth()
            .background(Palette.sheet)
            .presentationBackground(Palette.sheet)
            .accessibilityIdentifier("pendant.pairSheet")
            .task { await start() }
            .interactiveDismissDisabled(capture.omiUpdate.state.isRunning)
            .onDisappear { capture.leavePairing() }
            .onChange(of: PendantPairing.waitsForBluetooth(capture.shown.connection)) {
                if PendantPairing.waitsForBluetooth(capture.shown.connection) { hasGivenUp = false }
            }
            .givesUpPairing(
                since: capture.omiUpdate.holdsPairing || PendantPairing.waitsForBluetooth(capture.shown.connection)
                    ? nil : startedAt, phase: { phase }, hasGivenUp: $hasGivenUp)
    }

    private func start(skippingTried: Bool = false) async {
        let retry = !skippingTried && failure == .didNotPair ? connection.peripheral : nil
        hasGivenUp = false
        await capture.discoverPendant(skippingTried: skippingTried, retrying: retry) { startedAt = .now }
    }

    private func choose(_ pendant: DiscoveredPendant) {
        // The wait for it to pair starts at his pick.
        hasGivenUp = false
        startedAt = .now
        Task { await capture.choosePendant(pendant.id) }
    }

    private var title: String {
        switch phase {
        case .looking, .choosing: GlanceCopy.pair
        case .pairing: GlanceCopy.pairing
        case .paired: PhoneCopy.paired
        case .failed: PhoneCopy.notPaired
        }
    }

    private var color: Color {
        switch phase {
        case .paired: Palette.ok
        case .failed: Palette.flag
        default: Palette.fg
        }
    }

    @ViewBuilder private var content: some View {
        VStack(alignment: .leading, spacing: Metrics.Spacing.l) {
            switch phase {
            case .looking:
                VStack(alignment: .leading, spacing: Metrics.Spacing.s) {
                    Text(connection == .idle ? "Checking Bluetooth…" : "Looking nearby").font(.bodyStrong)
                    LightHint(moment: .looking, kind: kind)
                }
            case .choosing(let heard):
                VStack(alignment: .leading, spacing: Metrics.Spacing.m) {
                    PendantChoices(heard: heard, choose: choose) { Task { await start() } }
                    LightHint(moment: .choosing, kind: kind)
                }
            case .pairing:
                if !capture.omiUpdate.isActiveAtSetup {
                    VStack(alignment: .leading, spacing: Metrics.Spacing.m) {
                        RowGroup(surface: .sheet) { checks(failedAt: nil) }
                        if case .pairingPending = connection {
                            Text("Tap Pair on the Bluetooth request on this iPhone.").font(.line)
                        } else {
                            LightHint(moment: .found, kind: kind)
                        }
                    }
                }
            case .paired:
                RowGroup(surface: .sheet) { checks(failedAt: nil) }
                    // Here, not on the prompt: a prompt with nothing to show is no view, and its task would never run.
                    .task { await life?.refreshSettings() }
                PendantTranscriptionPrompt()
            case .failed(let reason):
                VStack(alignment: .leading, spacing: Metrics.Spacing.l) {
                    if failure?.missedScan != true, failure?.needsBluetoothSettings != true,
                        failure != .bluetoothUnsupported
                    {
                        RowGroup(surface: .sheet) { checks(failedAt: 1) }
                    }
                    Text(reason).font(.line).foregroundStyle(Palette.muted)
                }
            }

            if capture.omiUpdate.isActiveAtSetup || failure == .firmwareTooOld {
                OmiUpdateSection(isPairing: true)
            }

            if phase != .paired, failure?.needsBluetoothSettings != true, failure != .bluetoothUnsupported {
                lightGuideToggle
            }
        }
    }

    @ViewBuilder private var lightGuideToggle: some View {
        VStack(alignment: .leading, spacing: Metrics.Spacing.m) {
            QuietChip(title: showsLightGuide ? "Hide light guide" : "Show light guide") {
                Motion.animate(Motion.standard) { showsLightGuide.toggle() }
            }
            .accessibilityIdentifier("pendant.lightGuide.open")
            if showsLightGuide { ModelLightGuide(kind: kind) }
        }
    }

    private func checks(failedAt: Int?) -> some View {
        let words = ["Found", "Paired with this phone"]
        let passed = min(words.count, PendantPairing.foundCount(connection: connection, hasCaughtUp: true))
        // A failure is always the second check: the pendant was found, it did not pair.
        return CheckLines(
            lines: CheckLine.lines(
                "pair", words,
                passed: failedAt == nil ? passed : 1,
                failedAt: failedAt, isRunning: failedAt == nil)
        )
        .padding(Metrics.Spacing.l).frame(maxWidth: .infinity, alignment: .leading)
    }

    @ViewBuilder private var buttons: some View {
        switch phase {
        case .looking:
            Button(connection == .idle ? "Checking Bluetooth…" : GlanceCopy.looking) {}.buttonStyle(
                .pill(.filled, isBusy: true))
            Button(PhoneCopy.cancel) { dismiss() }.buttonStyle(.pill(.quiet))
        case .choosing:
            Button(PhoneCopy.cancel) { dismiss() }.buttonStyle(.pill(.quiet))
        case .pairing:
            if !capture.omiUpdate.isActiveAtSetup {
                Button(PhoneCopy.pairing) {}.buttonStyle(.pill(.filled, isBusy: true))
                // A new one may be a neighbour's, heard alone: let go of it and look for another. Never his known one.
                if !capture.hasKnownPendant {
                    Button("Not this one") { Task { await start(skippingTried: true) } }.buttonStyle(.pill(.quiet))
                        .accessibilityIdentifier("pendant.notThisOne")
                }
            }
            if !capture.omiUpdate.state.isRunning {
                Button(PhoneCopy.cancel) { dismiss() }.buttonStyle(.pill(.quiet))
            }
        case .paired:
            Button(GlanceCopy.done) { dismiss() }.buttonStyle(.pill(.filled)).accessibilityIdentifier(
                "pendant.pair.done")
        case .failed:
            if failure == .bluetoothUnauthorized {
                Button(GlanceCopy.openSettings) { openAppSettings() }.buttonStyle(.pill(.filled))
                Button(PhoneCopy.tryAgain) { Task { await start() } }.buttonStyle(.pill(.quiet))
            } else if failure != .bluetoothUnsupported && failure != .bluetoothOff {
                Button(failure?.missedScan == true ? PhoneCopy.scanAgain : PhoneCopy.tryAgain) {
                    Task { await start() }
                }
                .buttonStyle(.pill(.filled))
            }
            Button(PhoneCopy.cancel) { dismiss() }.buttonStyle(.pill(.quiet))
        }
    }
}

extension View {
    /// Past the wait since `since` and not paired, the pairing is given up: the sheet and the onboarding alike. One mark,
    /// whatever the phase at that instant: a pendant found then lost later still fails (`PendantPairing.of`), never
    /// spins on.
    func givesUpPairing(
        since: Date?, phase: @escaping () -> PendantPairing, hasGivenUp: Binding<Bool>
    ) -> some View {
        task(id: since) {
            guard since != nil else { return }
            try? await Task.sleep(for: .seconds(CaptureCondition.noPendantAfter))
            guard !Task.isCancelled else { return }
            // Choosing waits for his pick, which starts the wait again.
            switch phase() {
            case .paired, .choosing: break
            default: hasGivenUp.wrappedValue = true
            }
        }
    }
}

/// Post-pair pendant prompt shown only when the paired computer still needs transcription setup (`langs`), e.g.
/// incapable Macs, Windows PCs, or incomplete cloud voice settings. Silent on capable Macs where `init` already seeded
/// local voice. Whoever shows it reads the settings.
struct PendantTranscriptionPrompt: View {
    @Environment(ReadStore<SettingsView>.self) private var settings: ReadStore<SettingsView>?

    var body: some View {
        Group {
            if let view = settings?.value,
                let words = view.macStepWords
            {
                let needed = view.macSteps(in: "pendant").filter(\.status.needsHim)
                if !needed.isEmpty {
                    RowGroup(surface: .sheet) {
                        MacStepRows(steps: needed, words: words)
                            .padding(Metrics.Spacing.l)
                    }
                    .accessibilityIdentifier("pendant.pair.transcriptionPrompt")
                }
            }
        }
    }
}
