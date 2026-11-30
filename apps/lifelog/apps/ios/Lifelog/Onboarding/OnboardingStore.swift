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

    /// Where each row of "Set up your phone" stands, read from what the phone really has.
    func status(_ access: PhoneAccess) -> PhoneAccess.Status {
        switch access {
        case .notifications: permissions.notifications
        case .pendant:
            PhoneAccess.pendant(
                hasPendant: capture.hasKnownPendant, bluetooth: permissions.bluetooth, hasNone: record.hasNoPendant)
        case .location: permissions.location
        case .microphone: permissions.microphone
        case .health: permissions.appleHealth
        }
    }

    /// The step to ask now: none until Life's integrations came back, so no step is skipped by a read still coming.
    var next: OnboardingStep? {
        let phase = life.integrations.phase
        guard phase != .idle, phase != .loading else { return nil }
        return record.next(known: Onboarding.known(messaging: life.integrations.value?.messaging))
    }

    /// The ones he left that the phone still has no answer for.
    var left: [OnboardingStep] {
        record.shownLeft(known: Onboarding.known(messaging: life.integrations.value?.messaging))
    }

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

    /// He has a pendant after all, or none: its row reads not asked, or skipped.
    func setNoPendant(_ hasNone: Bool) {
        record.hasNoPendant = hasNone
        record.save(.standard)
    }

    /// His Allow on a row: the permission iOS prompts for, with his pick under Why?; the pendant's is its pairing
    /// (`OnboardingView`), whose central makes iOS ask for Bluetooth.
    func allow(_ access: PhoneAccess, pick: Int) async {
        switch access {
        case .notifications: await permissions.ask(.notifications, pick: pick)
        case .location: await permissions.ask(.location, pick: pick)
        case .health: await permissions.ask(.appleHealth)
        case .microphone: await permissions.ask(.microphone)
        case .pendant: await capture.askBluetooth()
        }
        await permissions.refresh()
    }
}
