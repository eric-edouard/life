import Incidents
import LifeTransport
import LifeUI
import LifeOnboarding
import LifeWire
import Observation
import ServerAPI
import WidgetKit

/// The first pairing's questions (`Onboarding`, Kit), kept on the phone and answered from what it really has: the
/// permissions iOS granted, the pendant it knows, Life's integrations. `OnboardingFlowView` asks them, then
/// the thread its interview.
@MainActor @Observable
final class OnboardingStore {
    let flow = OnboardingFlowMachine(timings: Motion.onboardingTimings)

    private(set) var record = Onboarding.read(.standard)
    /// Set aside while the computer doesn't answer: until the next launch, nothing kept.
    var isPutOff = false
    /// Setup opened again from Settings. Never kept: the next launch opens the app.
    var isAgain = false
    let permissions = PermissionsStore()
    /// Where onboarding and pendant pairing get stuck, for Life's developer.
    @ObservationIgnored let reporter: OnboardingReporter

    let capture: CaptureStore
    let life: LifeStore
    let reportedPendant: ReportedPendantStore?

    init(capture: CaptureStore, life: LifeStore, reportedPendant: ReportedPendantStore? = nil) {
        self.capture = capture
        self.life = life
        self.reportedPendant = reportedPendant
        reporter = OnboardingReporter(life: life)
        permissions.onPermissionState = { [weak life] permission, state in
            life?.reportPermission(permission, state: state)
        }
        // A phone set up before its record named the computer takes the one it is paired with.
        if record.isBegun, record.computer == nil, let computer = life.pairedComputer {
            change { $0.computer = computer }
        }
        // Only on the phone it is paired with: its keys never move, so a moved record waits for `begin`.
        if PhoneServices.needsPhoneSetup, record.isBegun, record.phone == nil, life.pairedComputer != nil,
            let phone = CaptureStore.phoneStamp()
        {
            change { $0.phone = phone }
        }
        pendantState.save()
        capture.onPendantPaired = { [weak self] in
            guard let self else { return }
            if self.record.hasNoPendant { self.setNoPendant(false) } else { self.syncPendantState() }
        }
        capture.onPendantForgotten = { [weak self] in
            guard let self else { return }
            self.reportedPendant?.forgetLocalConnection(pairing: self.life.pairedLife)
            self.syncPendantState()
        }
    }

    var pairedLife: PairedLife? { life.pairedLife }

    /// Check for sealed records without opening them or asking for Face ID.
    private var pairingWithCopies: PairedLife?
    var hasComputerCopies: Bool { pairingWithCopies != nil && pairingWithCopies == pairedLife }

    func readComputerCopies() async {
        pairingWithCopies = nil
        guard let pairing = pairedLife else { return }
        let items = try? await life.api.readVaultItems(for: pairing.target)
        guard !Task.isCancelled, pairedLife == pairing, items?.records.isEmpty == false else { return }
        pairingWithCopies = pairing
    }

    func change(_ change: (inout Onboarding) -> Void) {
        change(&record)
        record.save(.standard)
    }

    /// Phone accesses applicable to this device.
    static var activeAccesses: [PhoneAccess] {
        PhoneAccess.allCases.filter { access in
            switch access {
            case .location: PhoneServices.permissions.contains(.location)
            case .pendant: PhoneServices.permissions.contains(.bluetooth)
            case .health: AppleHealthReader.isAvailable
            case .notifications, .microphone: true
            }
        }
    }

    /// Where each phone access stands, read from what the phone really has.
    func status(_ access: PhoneAccess) -> PhoneAccess.Status {
        let live = permissions.status(access, hasPendant: capture.hasKnownPendant, hasNoPendant: record.hasNoPendant)
        if PhoneAccess.isPending(live), record.skippedAccesses.contains(access) {
            return .skipped
        }
        return live
    }

    /// Setup's steps only this phone can tell of, by id: done or not. One he left here, or that it can't tell, is absent.
    var setupFacts: [String: Bool] {
        var facts: [String: Bool] = next == .setupInterview ? ["interview": false] : [:]
        if record.answered.contains(.setupInterview), !record.left.contains(.setupInterview) {
            facts["interview"] = true
        }
        guard permissions.hasRead else { return facts }
        for (id, access) in [
            ("health", PhoneAccess.health), ("notifications", .notifications), ("location", .location),
        ]
        where Self.activeAccesses.contains(access) && status(access) != .skipped
            && (access != .health || permissions.hasReadHealth)
        {
            facts[id] = !access.isLeftToDo(status(access))
        }
        return facts
    }

    /// The step to ask now: the setup interview once onboarding has begun.
    var next: OnboardingStep? { record.next() }

    /// What iOS and Life answer now: the questions that need no asking.
    func refresh() async {
        async let integrations: Void = life.refreshIntegrations()
        await permissions.refresh(noting: life.thread)
        await integrations
    }

    /// Where the pendant is held relative to this device.
    var pendantPlace: ReportedPendant.Place {
        reportedPendant?.place(
            isConnectedHere: capture.isConnectedHere, hasKnownPendant: capture.hasKnownPendant
        ) ?? (capture.hasKnownPendant ? .here : .none)
    }

    /// One rule for visibility of pendant controls and Bluetooth: "I don't use one" only hides them
    /// when no pendant is held here or elsewhere.
    var effectiveHasNoPendant: Bool {
        ReportedPendant.isEffectiveNoPendant(hasNoPendant: record.hasNoPendant, place: pendantPlace)
    }

    /// The 3-state pendant model for this phone: `.paired`, `.undecided`, or `.none`.
    var pendantState: PendantState {
        PendantState(hasKnownPendant: capture.hasKnownPendant, hasNoPendant: record.hasNoPendant)
    }

    /// He has no pendant paired and picked "No pendant": pendant UI and voice-server nags stay hidden.
    func hasOnlyPhone(hasKnownPendant: Bool) -> Bool {
        PendantState(hasKnownPendant: hasKnownPendant, hasNoPendant: record.hasNoPendant) == .absent
    }

    private func syncPendantState() {
        pendantState.save()
        WidgetCenter.shared.reloadTimelines(ofKind: PendantSnapshot.widgetKind)
        ControlCenter.shared.reloadAllControls()
    }

    /// His "Open Life" at the end of the day: setup never shows again for this computer.
    func completeFlow() {
        isAgain = false
        change { $0.hasCompletedFlow = true }
    }

    /// His tap on Settings' "Set up your phone".
    func reopen() {
        change { $0.reopen() }
        isAgain = true
    }

    /// A pairing began it, `Onboarding.begin` deciding what that means here. The end-to-end flows never meet it.
    func begin() {
        #if DEBUG
            if E2E.isOn { return }
        #endif
        (isPutOff, isAgain) = (false, false)
        change { $0.begin(on: life.pairedComputer, phone: CaptureStore.phoneStamp()) }
    }

    /// His answer to `step`: Later, or what he allowed.
    func answer(_ step: OnboardingStep, isLeft: Bool) {
        record.answer(step, isLeft: isLeft)
        record.save(.standard)
    }

    /// He has a pendant after all, or none: its row reads not asked, or skipped. His pick here goes to Life
    /// (`phone.noPendant`); one Life read carries it out without writing it back.
    func setNoPendant(_ hasNone: Bool, writesToLife: Bool = true) {
        record.hasNoPendant = hasNone
        if hasNone { record.skippedAccesses.insert(.pendant) } else { record.skippedAccesses.remove(.pendant) }
        record.save(.standard)
        syncPendantState()
        if writesToLife { writeNoPendant() }
    }

    private func writeNoPendant() { PhoneSettings.setNoPendant(record.hasNoPendant, life: life) }

    /// His Allow on a row: the permission iOS prompts for, with his pick under Why?; the pendant's is its pairing
    /// (`OnboardingFlowView`), whose central makes iOS ask for Bluetooth.
    func allow(_ access: PhoneAccess, pick: Int) async {
        if let kind = PermissionsStore.kind(access) {
            await permissions.ask(kind, pick: pick)
        } else {
            await capture.askBluetooth()
        }
        // The pendant's search starts on this: it never waits for Health.
        await permissions.refresh(noting: life.thread, waitsForHealth: access == .health)
    }
}
