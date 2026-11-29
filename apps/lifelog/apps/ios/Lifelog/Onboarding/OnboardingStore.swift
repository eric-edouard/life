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

    /// The steps the phone already has an answer for, which are never asked.
    var known: Set<OnboardingStep> {
        var known: Set<OnboardingStep> = []
        if permissions.notifications != .notAsked { known.insert(.notifications) }
        if permissions.location != .notAsked { known.insert(.location) }
        if permissions.appleHealth != .notAsked { known.insert(.health) }
        if permissions.microphone != .notAsked { known.insert(.microphone) }
        if permissions.bluetooth != .notAsked { known.insert(.bluetooth) }
        if capture.hasKnownPendant { known.insert(.pendant) }
        if let messaging = life.integrations.value?.messaging,
            !messaging.contains(where: { $0.isSignedInFromPhone && !$0.isOn })
        {
            known.insert(.messaging)
        }
        return known
    }

    /// The step to ask now: none until Life's integrations came back, so no step is skipped by a read still coming.
    var next: OnboardingStep? {
        let phase = life.integrations.phase
        guard phase != .idle, phase != .loading else { return nil }
        return record.next(known: known)
    }

    /// The ones he left that the phone still has no answer for.
    var left: [OnboardingStep] { record.shownLeft(known: known) }

    /// What iOS and Life answer now: the questions that need no asking.
    func refresh() async {
        await permissions.refresh()
        await life.refreshIntegrations()
    }

    /// A first pairing began it. The end-to-end flows never meet it.
    func begin() {
        #if DEBUG
            if E2E.isOn { return }
        #endif
        record.begin()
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

    /// His Allow on a step: the permission iOS prompts for, or the central that makes iOS ask for Bluetooth.
    func allow(_ step: OnboardingStep) async {
        switch step {
        case .bluetooth: await capture.askBluetooth()
        case .notifications: await permissions.ask(.notifications)
        case .location: await permissions.ask(.location)
        case .health: await permissions.ask(.appleHealth)
        case .microphone: await permissions.ask(.microphone)
        case .pendant, .messaging: break
        }
        await permissions.refresh()
    }
}
