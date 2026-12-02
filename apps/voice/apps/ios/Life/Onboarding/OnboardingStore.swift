import LifeConnector
import Observation

/// The first pairing's questions (`Onboarding`, Kit), kept on the phone and answered from what it really has: the
/// permissions iOS granted, the pendant it knows, Life's integrations. The thread asks them (`OnboardingView`).
@MainActor @Observable
final class OnboardingStore {
    private(set) var record = Onboarding.read(.standard)
    let permissions = PermissionsStore()

    private let capture: CaptureStore
    private let life: LifeStore

    init(capture: CaptureStore, life: LifeStore) {
        self.capture = capture
        self.life = life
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

    /// The step to ask now: the setup interview once onboarding has begun.
    var next: OnboardingStep? { record.next() }

    /// The ones he left that the phone still has no answer for.
    var left: [OnboardingStep] { record.shownLeft() }

    /// Unfinished onboarding steps (unasked or deferred).
    var pendingSteps: [OnboardingStep] {
        record.pendingSteps()
    }

    /// Total unfinished setup items (pending phone accesses + unfinished onboarding steps).
    var remainingCount: Int {
        pendingAccesses.count + pendingSteps.count
    }

    /// What iOS and Life answer now: the questions that need no asking.
    func refresh() async {
        await permissions.refresh(noting: life.thread)
        await life.refreshIntegrations()
    }

    /// Whether the dedicated screen-by-screen onboarding flow should show after a first pairing.
    /// Existing users who already answered steps before `hasCompletedFlow` existed stay on the thread.
    var shouldShowFlow: Bool {
        record.isBegun && !record.hasCompletedFlow && record.answered.isEmpty && !pendingAccesses.isEmpty
    }

    /// Marks the dedicated screen-by-screen onboarding flow complete so the user lands cleanly in the thread.
    func completeFlow() {
        record.hasCompletedFlow = true
        record.save(.standard)
    }

    /// A first pairing began it. The end-to-end flows never meet it.
    func begin() {
        #if DEBUG
            if E2E.isOn { return }
        #endif
        record.begin()
        record.hasCompletedFlow = false
        record.save(.standard)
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

    /// He has a pendant after all, or none: its row reads not asked, or skipped.
    func setNoPendant(_ hasNone: Bool) {
        record.hasNoPendant = hasNone
        if hasNone { record.skippedAccesses.insert(.pendant) } else { record.skippedAccesses.remove(.pendant) }
        record.save(.standard)
    }

    /// Dismisses a single phone access from the setup list (still configurable anytime in Settings).
    func skip(_ access: PhoneAccess) {
        record.skippedAccesses.insert(access)
        if access == .pendant { record.hasNoPendant = true }
        record.save(.standard)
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
