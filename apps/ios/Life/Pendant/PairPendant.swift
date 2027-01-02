import CaptureTypes
import Incidents
import LifeNavigation
import LifeUI
import LifeWire
import PendantProtocol
import ServerAPI
import SwiftUI

/// Pairing a pendant, in place on a page or as a sheet: it looks nearby and says each step as the pendant reports it.
/// One pendant heard is taken; several, or one other than the remembered one, ask which is his, so a neighbour's is
/// never read. The first sync carries on in the background once paired.
struct PairPendant: View {
    /// He asked to pair; false on a page that only offers it.
    @Binding var hasStarted: Bool
    /// Where setup sent him: "I don't need this", until one is found.
    var canSkip = false
    let done: () -> Void
    @Environment(CaptureStore.self) private var capture
    @Environment(ReportedPendantStore.self) private var reported: ReportedPendantStore?
    @Environment(OnboardingStore.self) private var onboarding: OnboardingStore?
    @Environment(LifeSettingsActions.self) private var settingsActions: LifeSettingsActions?
    @Environment(OutsideThreadDoor.self) private var door: OutsideThreadDoor?
    @State private var startedAt: Date?
    @State private var hasGivenUp = false
    /// Freeing it from another phone first. Nil until the page shows, which opens there when another phone holds it.
    @State private var freeing: Bool?

    private var elsewhere: ReportedPendant? {
        reported?.place(isConnectedHere: capture.isConnectedHere, hasKnownPendant: capture.hasKnownPendant).reported
    }

    private var isFreeing: Bool { freeing ?? (elsewhere != nil) }

    private var connection: ConnectionState { capture.shown.connection }

    private var failure: PendantPairing.Failure? {
        .of(
            connection: connection, found: capture.shown.foundPendant, hasCaughtUp: true, hasGivenUp: hasGivenUp,
            kind: capture.shown.deviceKind, firmwareRevision: capture.shown.firmwareRevision,
            isBluetoothRestricted: capture.isBluetoothRestricted)
    }

    private var phase: PendantPairing {
        if capture.omiUpdate.holdsPairing { return .pairing }
        return .of(
            connection: connection, found: capture.shown.foundPendant, hasCaughtUp: true, hasGivenUp: hasGivenUp,
            kind: capture.shown.deviceKind, firmwareRevision: capture.shown.firmwareRevision,
            modelNumber: capture.shown.modelNumber, isBluetoothRestricted: capture.isBluetoothRestricted)
    }

    private var stage: PendantPairStage {
        let kind = capture.guidanceKind
        guard hasStarted else { return PendantPairStage(.start, kind: kind) }
        let isAsked = if case .pairingPending = connection { true } else { false }
        return PendantPairStage(phase: phase, failure: failure, isAsked: isAsked, kind: kind)
    }

    var body: some View {
        Group {
            if isFreeing {
                FreePendant(kind: capture.guidanceKind, elsewhere: elsewhere, canPairAnother: elsewhere != nil) { _ in
                    (hasGivenUp, freeing) = (false, false)
                }
            } else {
                pairing
            }
        }
        .onAppear { freeing = isFreeing }
        .task(id: hasStarted && !isFreeing) { if hasStarted, !isFreeing { await start() } }
        .onDisappear {
            capture.leavePairing()
            hasStarted = false
        }
    }

    @ViewBuilder private var pairing: some View {
        let stage = stage
        let isWaiting = PendantPairing.waitsForBluetooth(connection)
        VStack(spacing: Metrics.Spacing.l) {
            // An Omi's update holds the pairing: its card says what happens.
            if hasStarted, capture.omiUpdate.isActiveAtSetup {
                OmiUpdateSection(isPairing: true)
            } else {
                PairPendantLook(
                    stage: stage,
                    // A new one may be a neighbour's, heard alone. Never his known one.
                    canRefuse: capture.canRefusePendant, actions: actions(stage))
                if stage.state == .paired {
                    // Here, not on the prompt: a prompt with nothing to show is no view, and its task would never run.
                    PendantTranscriptionPrompt()
                } else if hasStarted, failure == .firmwareTooOld {
                    OmiUpdateSection(isPairing: true)
                }
            }
            if canSkip, ![.pairing, .paired].contains(phase) {
                if onboarding?.record.hasNoPendant == true, let elsewhere {
                    Text(elsewhere.stillLinkedLine(for: reported?.viewer ?? PhoneServices.pendantViewer))
                        .font(.line).foregroundStyle(Palette.muted).multilineTextAlignment(.center)
                        .accessibilityIdentifier("pendant.pair.stillLinked")
                } else if onboarding?.pendantState == .undecided
                    || (elsewhere != nil && onboarding?.record.hasNoPendant != true)
                {
                    Button("I don’t use one") {
                        onboarding?.setNoPendant(true)
                        done()
                    }
                    .buttonStyle(.pill(.quiet))
                    .accessibilityIdentifier("pendant.pair.noPendant")
                } else {
                    SkipSetupStep(place: .pairPendant, onSkip: done)
                }
            }
        }
        .haptic(.success, trigger: stage.state == .paired) { _, isPaired in isPaired }
        .task(id: stage.state == .paired) {
            if stage.state == .paired {
                if onboarding?.record.hasNoPendant == true { onboarding?.setNoPendant(false) }
                await settingsActions?.refreshSettings()
            }
        }
        .onChange(of: isWaiting) { _, isWaiting in if isWaiting { hasGivenUp = false } }
        .givesUpPairing(
            since: capture.omiUpdate.holdsPairing || isWaiting ? nil : startedAt, phase: { phase },
            hasGivenUp: $hasGivenUp)
    }

    private func actions(_ stage: PendantPairStage) -> PairPendantLook.Actions {
        .init(
            act: { act(stage) }, refuse: { look(skippingTried: true) }, choose: choose, lookAgain: { look() },
            openGuide: { door?.open(.pendant(.lightGuide), zoom: .system) },
            free: PendantFreeing.mayHelp(failure, kind: capture.guidanceKind)
                ? {
                    capture.leavePairing()
                    (startedAt, hasGivenUp, freeing) = (nil, false, true)
                } : nil)
    }

    private func act(_ stage: PendantPairStage) {
        switch stage.state {
        case .start: hasStarted = true
        case .paired: done()
        case .notAllowed: openAppSettings()
        // No button: nothing here can allow it.
        case .restricted: break
        case .looking, .choosing, .found, .noneFound, .bluetoothOff, .noAnswer, .failed: look()
        }
    }

    private func look(skippingTried: Bool = false) {
        Task { await start(skippingTried: skippingTried) }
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
}

/// How pairing looks, whatever it reads: the pendant and its light, what happens now, the three steps and one button.
struct PairPendantLook: View {
    struct Actions {
        /// The stage's own button.
        var act: () -> Void = { /* made up */  }
        /// "Not this one".
        var refuse: () -> Void = { /* made up */  }
        var choose: (DiscoveredPendant) -> Void = { _ in /* made up */ }
        var lookAgain: () -> Void = { /* made up */  }
        var openGuide: () -> Void = { /* made up */  }
        /// Nil: no other phone can be why.
        var free: (() -> Void)?
    }

    let stage: PendantPairStage
    /// Whether the one found may be somebody else's.
    var canRefuse = false
    var actions = Actions()

    var body: some View {
        VStack(spacing: Metrics.Spacing.m) {
            if case .choosing(let heard) = stage.state {
                picture
                PendantChoices(heard: heard, choose: actions.choose, rescan: actions.lookAgain)
                    .frame(maxWidth: .infinity, alignment: .leading)
                LightHint(moment: .choosing, kind: stage.kind)
            } else {
                SetupStage(
                    title: stage.title, lead: stage.lead, lines: lines, button: button, isBusy: stage.isBusy,
                    id: stage.state == .paired ? "pendant.pair.done" : "pendant.pair.act", act: actions.act
                ) { picture }
                if isFound, canRefuse {
                    Button("Not this one", action: actions.refuse).buttonStyle(.pill(.quiet))
                        .accessibilityIdentifier("pendant.notThisOne")
                }
                if let free = actions.free {
                    Text(PendantFreeing.stuckHelp).font(.line).foregroundStyle(Palette.muted)
                        .multilineTextAlignment(.center).fixedSize(horizontal: false, vertical: true)
                        .accessibilityIdentifier("pendant.stuckHelp")
                    Button(PendantFreeing.offer, action: free).buttonStyle(.pill(.quiet))
                        .accessibilityIdentifier("pendant.free.open")
                }
                if stage.canRetry, button != nil {
                    Button("What its light means", action: actions.openGuide).buttonStyle(.pill(.quiet))
                        .accessibilityIdentifier("pendant.lightGuide.open")
                }
            }
        }
        .motion(Motion.standard, value: stage)
    }

    private var isFound: Bool { if case .found = stage.state { true } else { false } }

    /// An iPhone that can't use Bluetooth at all has nothing to try again.
    private var button: String? {
        stage.state == .failed(PendantPairing.Failure.bluetoothUnsupported.words) ? nil : stage.button
    }

    private var picture: some View {
        PendantPicture(light: 0, led: stage.light?.led).frame(height: Metrics.Settings.pairLamp)
    }

    private var lines: [FinishLine] {
        guard let done = stage.stepsDone else { return [] }
        return PendantPairStage.steps.enumerated().map { index, words in
            FinishLine(
                words, index < done ? .done : index == done ? .now : .next,
                note: index == 0 && done == 0 ? stage.readyLight : nil)
        }
    }
}

#if DEBUG
    private struct PairSample: View {
        let state: PendantPairStage.State
        var kind: DeviceKind? = .limitless

        var body: some View {
            ScrollView {
                PairPendantLook(stage: PendantPairStage(state, kind: kind), canRefuse: true)
                    .padding(Metrics.gutter)
            }
            .background(Palette.bg)
        }
    }

    #Preview("Pair: start") { PairSample(state: .start) }
    #Preview("Pair: start, model not known, dark") {
        PairSample(state: .start, kind: nil).preferredColorScheme(.dark)
    }
    #Preview("Pair: looking") { PairSample(state: .looking) }
    #Preview("Pair: looking, Omi") { PairSample(state: .looking, kind: .omi) }
    #Preview("Pair: several nearby") {
        PairSample(
            state: .choosing([
                DiscoveredPendant(id: UUID(), name: "Omi", rssi: -48),
                DiscoveredPendant(id: UUID(), name: "Omi", rssi: -71),
            ]), kind: .omi)
    }
    #Preview("Pair: found") { PairSample(state: .found(isAsked: true)) }
    #Preview("Pair: found, not asked yet, dark") {
        PairSample(state: .found(isAsked: false)).preferredColorScheme(.dark)
    }
    #Preview("Pair: paired") { PairSample(state: .paired) }
    #Preview("Pair: none found") { PairSample(state: .noneFound) }
    #Preview("Pair: Bluetooth off") { PairSample(state: .bluetoothOff) }
    #Preview("Pair: Bluetooth restricted") { PairSample(state: .restricted) }
    #Preview("Pair: Bluetooth not allowed") { PairSample(state: .notAllowed) }
    #Preview("Pair: no answer") { PairSample(state: .noAnswer) }
    #Preview("Pair: not paired") { PairSample(state: .failed(PendantPairing.didNotPair)) }
    #Preview("Pair: largest text") { PairSample(state: .start).dynamicTypeSize(.accessibility5) }
#endif
