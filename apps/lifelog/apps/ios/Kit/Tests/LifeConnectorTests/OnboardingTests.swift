import Foundation
import Testing

@testable import LifeConnector

/// A defaults of its own, empty.
private func freshDefaults() -> UserDefaults {
    let name = "onboarding-tests-\(UUID().uuidString)"
    let defaults = UserDefaults(suiteName: name) ?? .standard
    defaults.removePersistentDomain(forName: name)
    return defaults
}

@Test func nextIsNilBeforeItBeginsThenTheFirstStepNotKnownOrAnswered() {
    var onboarding = Onboarding()
    #expect(onboarding.next(known: []) == nil)
    onboarding.begin()
    #expect(onboarding.next(known: []) == .notifications)
    onboarding.answer(.notifications, isLeft: false)
    #expect(onboarding.next(known: []) == .location)
    // Bluetooth already answered on the phone: skipped, and what he left is asked again.
    #expect(onboarding.next(known: [.location, .bluetooth]) == .microphone)
}

@Test func anAnswerIsKeptOnceAndALaterOneShowsAsLeft() {
    var onboarding = Onboarding()
    onboarding.begin()
    onboarding.answer(.notifications, isLeft: false)
    onboarding.answer(.notifications, isLeft: false)
    onboarding.answer(.location, isLeft: true)
    #expect(onboarding.answered == [.notifications, .location])
    #expect(onboarding.shownLeft(known: []) == [.location])
    // One the phone has an answer for is not shown as left.
    #expect(onboarding.shownLeft(known: [.location]).isEmpty)
}

@Test func askedAgainAStepComesNextAndIsNoLongerLeft() {
    var onboarding = Onboarding()
    onboarding.begin()
    onboarding.answer(.notifications, isLeft: true)
    onboarding.answer(.location, isLeft: false)
    onboarding.ask(again: .notifications)
    #expect(onboarding.next(known: []) == .notifications)
    #expect(onboarding.left.isEmpty)
    #expect(onboarding.answered == [.location])
}

@Test func whatHeAnsweredIsKeptOnThePhone() {
    let defaults = freshDefaults()
    var onboarding = Onboarding()
    onboarding.begin()
    onboarding.answer(.health, isLeft: true)
    onboarding.save(defaults)
    #expect(Onboarding.read(defaults) == onboarding)
    // Nothing kept, or a value this build cannot read: nothing answered yet.
    #expect(Onboarding.read(freshDefaults()) == Onboarding())
    defaults.set(Data("not json".utf8), forKey: Onboarding.key)
    #expect(Onboarding.read(defaults) == Onboarding())
}

@Test func theIntroductionNamesWhatLifeReadsOnHisMacAtMostThree() {
    #expect(Onboarding.introduction(reading: []) == "I’m on your Mac now.")
    #expect(Onboarding.introduction(reading: ["Mail"]) == "I’m on your Mac now, reading your mail.")
    #expect(
        Onboarding.introduction(reading: ["Mail", "iMessage"]) == "I’m on your Mac now, reading your mail and imessage."
    )
    #expect(
        Onboarding.introduction(reading: ["Mail", "iMessage", "Calendar"])
            == "I’m on your Mac now, reading your mail, imessage and calendar.")
    #expect(
        Onboarding.introduction(reading: ["Mail", "iMessage", "Calendar", "Contacts"])
            == "I’m on your Mac now, reading your mail, imessage and calendar.")
}

@Test func everyStepSaysItsOwnWordsOnce() {
    #expect(
        OnboardingStep.allCases
            == [.notifications, .location, .bluetooth, .microphone, .health, .pendant, .messaging, .setupInterview])
    #expect(OnboardingStep.allCases.map(\.isPermission) == [true, true, true, true, true, false, false, false])
    #expect(OnboardingStep.pendant.answer == "Omi" && OnboardingStep.messaging.answer == "Connect")
    #expect(OnboardingStep.pendant.later == "Not now" && OnboardingStep.location.later == "Later")
    #expect(OnboardingStep.notifications.thanks != nil && OnboardingStep.health.thanks == nil)
    #expect(OnboardingStep.messaging.leftTitle == "Connect your messaging apps")
    #expect(OnboardingStep.setupInterview.leftTitle == "Tell Life what’s going on")
    #expect(OnboardingStep.setupInterview.why.hasSuffix("what you want this year."))
    #expect(OnboardingStep.setupInterview.question == "Just talk." && OnboardingStep.setupInterview.later == "Later")
    #expect(OnboardingStep.setupInterview.thanks == nil)
}

@Test func theSetupInterviewIsTheLastStepAskedAndNeverKnown() {
    var onboarding = Onboarding()
    onboarding.begin()
    // The steps before it: the permissions, the pendant, his messaging apps.
    #expect(
        OnboardingStep.allCases.last == .setupInterview && OnboardingStep.allCases.dropLast().last == .messaging)
    // Asked once everything before it is done, and asked again after a Later.
    for step in OnboardingStep.allCases where step != .setupInterview {
        onboarding.answer(step, isLeft: false)
    }
    #expect(onboarding.next(known: []) == .setupInterview)
    onboarding.answer(.setupInterview, isLeft: true)
    #expect(onboarding.next(known: []) == nil)
    onboarding.ask(again: .setupInterview)
    #expect(onboarding.next(known: []) == .setupInterview)
    // Never known: the phone has no answer for what he says in it, so the phone cannot skip it.
    #expect(
        !Onboarding.known(asked: Set(OnboardingStep.allCases), hasPendant: true, messaging: [])
            .contains(.setupInterview))
}

/// The words he sends while the setup interview asks and its question shows go on its own tab; with a turn on the
/// screen, any other step's, and none's, they keep the thread's.
@Test func theSetupInterviewAsksOnItsOwnTabOnlyWhileItsQuestionShowsAndEveryOtherStepKeepsTheThreads() {
    let thread = MainSessionScreen(open: "life:card/a", tab: "thread")
    let interview = Onboarding.screen(thread, asking: .setupInterview, isOpeningShown: true)
    #expect(interview == MainSessionScreen(open: "life:card/a", tab: Onboarding.setupInterviewTab))
    // A turn on the screen: his words answer it, not the question it does not draw.
    #expect(Onboarding.screen(thread, asking: .setupInterview, isOpeningShown: false) == thread)
    #expect(Onboarding.screen(thread, asking: .notifications, isOpeningShown: true) == thread)
    #expect(Onboarding.screen(thread, asking: nil, isOpeningShown: true) == thread)
}

@Test func knownIsWhatThePhoneAlreadyHasAndMessagingOnlyWhenNothingIsLeftToConnect() throws {
    let line = try IntegrationList.parsed(
        #"""
        [{"id":"network:line","group":"messaging","name":"LINE","icon":"line","privacy":"","state":"off",
          "requirements":[{"kind":"sign_in","with":"network"}]}]
        """#
    ).messaging
    // Only permissions count as asked; a network to sign in to keeps messaging to ask.
    #expect(Onboarding.known(asked: [.location, .pendant], hasPendant: false, messaging: line) == [.location])
    #expect(Onboarding.known(asked: [], hasPendant: true, messaging: line) == [.pendant])
    // Nothing to connect, or Life's list not read: messaging is never asked with an empty box.
    #expect(Onboarding.known(asked: [], hasPendant: false, messaging: []) == [.messaging])
    #expect(Onboarding.known(asked: [], hasPendant: false, messaging: nil) == [.messaging])
}
