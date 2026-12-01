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
    #expect(onboarding.next(known: []) == .messaging)
    #expect(onboarding.next(known: [.messaging]) == .setupInterview)
}

@Test func anAnswerIsKeptOnceAndALaterOneShowsAsLeft() {
    var onboarding = Onboarding()
    onboarding.begin()
    onboarding.answer(.messaging, isLeft: true)
    onboarding.answer(.messaging, isLeft: true)
    #expect(onboarding.answered == [.messaging])
    #expect(onboarding.shownLeft(known: []) == [.messaging])
    // One the phone has an answer for is not shown as left.
    #expect(onboarding.shownLeft(known: [.messaging]).isEmpty)
    onboarding.ask(again: .messaging)
    #expect(onboarding.next(known: []) == .messaging && onboarding.left.isEmpty)
}

@Test func whatHeAnsweredIsKeptOnThePhoneAndAnEarlierBuildsStepsAreDropped() {
    let defaults = freshDefaults()
    var onboarding = Onboarding()
    onboarding.begin()
    onboarding.answer(.messaging, isLeft: true)
    onboarding.hasNoPendant = true
    onboarding.save(defaults)
    #expect(Onboarding.read(defaults) == onboarding)
    // Nothing kept, or a value this build cannot read: nothing answered yet.
    #expect(Onboarding.read(freshDefaults()) == Onboarding())
    defaults.set(Data("not json".utf8), forKey: Onboarding.key)
    #expect(Onboarding.read(defaults) == Onboarding())
    // The permissions were steps once: what he answered still reads, without them.
    let earlier = #"{"isBegun":true,"answered":["notifications","bluetooth","messaging"],"left":["location"]}"#
    defaults.set(Data(earlier.utf8), forKey: Onboarding.key)
    let read = Onboarding.read(defaults)
    #expect(read.isBegun && read.answered == [.messaging] && read.left.isEmpty && !read.hasNoPendant)
}

@Test func theIntroductionNamesWhatLifeReadsOnHisComputerAtMostThree() {
    #expect(Onboarding.introduction(reading: []) == "I’m on your computer now.")
    #expect(Onboarding.introduction(reading: ["Mail"]) == "I’m on your computer now, reading your mail.")
    #expect(
        Onboarding.introduction(reading: ["Mail", "iMessage"])
            == "I’m on your computer now, reading your mail and imessage."
    )
    #expect(
        Onboarding.introduction(reading: ["Mail", "iMessage", "Calendar"])
            == "I’m on your computer now, reading your mail, imessage and calendar.")
    #expect(
        Onboarding.introduction(reading: ["Mail", "iMessage", "Calendar", "Contacts"])
            == "I’m on your computer now, reading your mail, imessage and calendar.")
}

@Test func theSetupListAsksInItsOrderAndEachRowSaysWhereItStands() {
    #expect(PhoneAccess.allCases == [.notifications, .pendant, .location, .microphone, .health])
    #expect(PhoneAccess.pendant.allow == "Pair" && PhoneAccess.health.allow == "Allow")
    #expect(PhoneAccess.location.line(.half).hasPrefix("Half done"))
    #expect(PhoneAccess.location.line(.limited(.whileOpen)) == "Only while the app is open · choose Always")
    #expect(PhoneAccess.pendant.line(.allowed, paired: "battery 92%") == "Paired · battery 92%")
    // Half done still waits on him; limited and off send him to Settings.
    #expect(PhoneAccess.isWaiting(.half) && !PhoneAccess.isWaiting(.limited(.quiet)))
    #expect(PhoneAccess.needsSettings(.off) && PhoneAccess.needsSettings(.limited(.approximate)))
    #expect(!PhoneAccess.needsSettings(.asked))
    #expect(PhoneAccess.location.fix(.limited(.approximate)).last == "Turn on **Precise Location**")
    // The pendant: paired first, then Bluetooth refused, then no pendant.
    #expect(PhoneAccess.pendant(hasPendant: true, bluetooth: .off, hasNone: true) == .allowed)
    #expect(PhoneAccess.pendant(hasPendant: false, bluetooth: .off, hasNone: true) == .off)
    #expect(PhoneAccess.pendant(hasPendant: false, bluetooth: .notAsked, hasNone: true) == .skipped)
    #expect(PhoneAccess.pendant.choices?.options[PhoneAccess.noPendantIndex].title == PhoneAccess.noPendant)
    #expect(Onboarding.leaveAny(PhoneAccess.allCases.count) == "Five things so I can help; leave any of them.")
    #expect(OnboardingStep.messaging.leftTitle == "Connect your messaging apps")
    #expect(OnboardingStep.setupInterview.question == "Just talk.")
}

@Test func theSetupInterviewIsTheLastStepAskedAndNeverKnown() {
    var onboarding = Onboarding()
    onboarding.begin()
    #expect(OnboardingStep.allCases == [.messaging, .setupInterview])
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
        !Onboarding.known(messaging: []).contains(.setupInterview))
}

/// The words he sends while the setup interview asks and its question shows go on its own tab; with a turn on the
/// screen, any other step's, and none's, they keep the thread's.
@Test func theSetupInterviewAsksOnItsOwnTabOnlyWhileItsQuestionShowsAndEveryOtherStepKeepsTheThreads() {
    let thread = MainSessionScreen(open: "life:card/a", tab: "thread")
    let interview = Onboarding.screen(thread, asking: .setupInterview, isOpeningShown: true)
    #expect(interview == MainSessionScreen(open: "life:card/a", tab: Onboarding.setupInterviewTab))
    // A turn on the screen: his words answer it, not the question it does not draw.
    #expect(Onboarding.screen(thread, asking: .setupInterview, isOpeningShown: false) == thread)
    #expect(Onboarding.screen(thread, asking: .messaging, isOpeningShown: true) == thread)
    #expect(Onboarding.screen(thread, asking: nil, isOpeningShown: true) == thread)
}

@Test func knownIsWhatThePhoneAlreadyHasAndMessagingOnlyWhenNothingIsLeftToConnect() throws {
    let line = try IntegrationList.parsed(
        #"""
        [{"id":"network:line","group":"messaging","name":"LINE","icon":"line","privacy":"","state":"off",
          "requirements":[{"kind":"sign_in","with":"network"}]}]
        """#
    ).messaging
    // A network to sign in to keeps messaging to ask.
    #expect(Onboarding.known(messaging: line).isEmpty)
    // Nothing to connect, or Life's list not read: messaging is never asked with an empty box.
    #expect(Onboarding.known(messaging: []) == [.messaging])
    #expect(Onboarding.known(messaging: nil) == [.messaging])
}
