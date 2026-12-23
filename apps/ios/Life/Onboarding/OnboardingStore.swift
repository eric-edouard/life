import LifeUI
import LifeOnboarding
import LifeWire
import Observation

/// The first pairing's questions (`Onboarding`, Kit), kept on the phone and answered from what it really has: the
/// permissions iOS granted, the pendant it knows, Life's integrations. The thread asks them (`OnboardingView`).
@MainActor @Observable
final class OnboardingStore {
    let flow = OnboardingFlowMachine(timings: Motion.onboardingTimings)

    private(set) var record = Onboarding.read(.standard)
    /// Set aside while the computer doesn't answer: until the next launch, nothing kept.
    var isPutOff = false
    let permissions = PermissionsStore()
    /// Where onboarding and pendant pairing get stuck, for Life's developer.
    @ObservationIgnored let reporter: OnboardingReporter

    let capture: CaptureStore
    let life: LifeStore

    init(capture: CaptureStore, life: LifeStore) {
        self.capture = capture
        self.life = life
        reporter = OnboardingReporter(life: life)
        // A phone set up before its record named the computer takes the one it is paired with.
        if record.isBegun, record.computer == nil, let computer = life.pairedComputer {
            change { $0.computer = computer }
        }
    }

    func change(_ change: (inout Onboarding) -> Void) {
        change(&record)
        record.save(.standard)
    }

    /// Phone accesses applicable to this device.
    static var activeAccesses: [PhoneAccess] {
        PhoneAccess.allCases.filter { $0 != .health || AppleHealthReader.isAvailable }
    }

    /// Where each row of "Set up your phone" stands, read from what the phone really has.
    func status(_ access: PhoneAccess) -> PhoneAccess.Status {
        let live = permissions.status(access, hasPendant: capture.hasKnownPendant, hasNoPendant: record.hasNoPendant)
        if PhoneAccess.isPending(live), record.skippedAccesses.contains(access) {
            return .skipped
        }
        return live
    }

    /// Only the active phone accesses that are not yet set up.
    var pendingAccesses: [PhoneAccess] {
        Self.activeAccesses.filter { PhoneAccess.isPending(status($0)) }
    }

    /// Setup's steps only this phone can tell of, by id: done or not. One he left here, or that it can't tell, is absent.
    var setupFacts: [String: Bool] { setupFacts(countingLeft: false) }

    /// `countingLeft`: one he left here is not done, for the walk, which offers it again at its end.
    func setupFacts(countingLeft: Bool) -> [String: Bool] {
        var facts: [String: Bool] = next == .setupInterview ? ["interview": false] : [:]
        if record.answered.contains(.setupInterview), !record.left.contains(.setupInterview) {
            facts["interview"] = true
        }
        guard permissions.hasRead else { return facts }
        for (id, access) in [
            ("health", PhoneAccess.health), ("notifications", .notifications), ("location", .location),
        ]
        where Self.activeAccesses.contains(access) && (access != .health || permissions.hasReadHealth) {
            let status = status(access)
            if status == .skipped {
                if countingLeft { facts[id] = false }
            } else {
                facts[id] = !access.isShownInCard(status)
            }
        }
        return facts
    }

    /// The step to ask now: the setup interview once onboarding has begun.
    var next: OnboardingStep? { record.next() }

    /// The ones he left that the phone still has no answer for.
    var left: [OnboardingStep] { record.shownLeft() }

    /// What iOS and Life answer now: the questions that need no asking.
    func refresh() async {
        async let integrations: Void = life.refreshIntegrations()
        await permissions.refresh(noting: life.thread)
        await integrations
    }

    /// He has no pendant paired and picked "I don't have one": pendant UI and voice-server nags stay hidden.
    func hasOnlyPhone(hasKnownPendant: Bool) -> Bool {
        !hasKnownPendant && record.hasNoPendant
    }

    /// His "Open Life" at the end of the day: setup never shows again for this computer.
    func completeFlow() { change { $0.hasCompletedFlow = true } }

    /// A pairing began it, `Onboarding.begin` deciding what that means here. The end-to-end flows never meet it.
    func begin() {
        #if DEBUG
            if E2E.isOn { return }
        #endif
        isPutOff = false
        change { $0.begin(on: life.pairedComputer) }
    }

    /// His answer to `step`: Later, or what he allowed.
    func answer(_ step: OnboardingStep, isLeft: Bool) {
        record.answer(step, isLeft: isLeft)
        record.save(.standard)
    }

    /// One of the steps he left, asked again now.
    func ask(again step: OnboardingStep) {
        record.ask(again: step)
        record.save(.standard)
    }

    /// He has a pendant after all, or none: its row reads not asked, or skipped. His pick here goes to Life
    /// (`phone.noPendant`); one Life read carries it out without writing it back.
    func setNoPendant(_ hasNone: Bool, writesToLife: Bool = true) {
        record.hasNoPendant = hasNone
        if hasNone { record.skippedAccesses.insert(.pendant) } else { record.skippedAccesses.remove(.pendant) }
        record.save(.standard)
        if writesToLife { writeNoPendant() }
    }

    private func writeNoPendant() { PhoneSettings.setNoPendant(record.hasNoPendant, life: life) }

    /// Dismisses a single phone access from the setup list (still configurable anytime in Settings).
    func skip(_ access: PhoneAccess) {
        record.skippedAccesses.insert(access)
        if access == .pendant { record.hasNoPendant = true }
        record.save(.standard)
        if access == .pendant { writeNoPendant() }
    }

    /// His Allow on a row: the permission iOS prompts for, with his pick under Why?; the pendant's is its pairing
    /// (`OnboardingView`), whose central makes iOS ask for Bluetooth.
    func allow(_ access: PhoneAccess, pick: Int) async {
        if let kind = PermissionsStore.kind(access) {
            await permissions.ask(kind, pick: pick)
        } else {
            await capture.askBluetooth()
        }
        await permissions.refresh(noting: life.thread)
    }
}
