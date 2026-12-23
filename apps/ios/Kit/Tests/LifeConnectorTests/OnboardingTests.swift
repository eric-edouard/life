@testable import LifeWire
import Foundation
import Testing

/// A defaults of its own, empty.
private func freshDefaults() -> UserDefaults {
    let name = "onboarding-tests-\(UUID().uuidString)"
    let defaults = UserDefaults(suiteName: name) ?? .standard
    defaults.removePersistentDomain(forName: name)
    return defaults
}

@Test func nextIsNilBeforeItBeginsThenTheFirstStepNotKnownOrAnswered() {
    var onboarding = Onboarding()
    #expect(onboarding.next() == nil)
    onboarding.begin()
    #expect(onboarding.next() == .setupInterview)
    #expect(onboarding.next(known: [.setupInterview]) == nil)
}

@Test func anAnswerIsKeptOnceAndALaterOneShowsAsLeft() {
    var onboarding = Onboarding()
    onboarding.begin()
    onboarding.answer(.setupInterview, isLeft: true)
    onboarding.answer(.setupInterview, isLeft: true)
    #expect(onboarding.answered == [.setupInterview])
    #expect(onboarding.shownLeft() == [.setupInterview])
    // One the phone has an answer for is not shown as left.
    #expect(onboarding.shownLeft(known: [.setupInterview]).isEmpty)
    onboarding.ask(again: .setupInterview)
    #expect(onboarding.next() == .setupInterview && onboarding.left.isEmpty)
}

@Test func whatHeAnsweredIsKeptOnThePhoneAndAnUnreadableValueStartsOver() {
    let defaults = freshDefaults()
    var onboarding = Onboarding()
    onboarding.begin()
    onboarding.answer(.setupInterview, isLeft: true)
    onboarding.hasNoPendant = true
    onboarding.save(defaults)
    #expect(Onboarding.read(defaults) == onboarding)
    // Nothing kept, or a value this build cannot read: nothing answered yet.
    #expect(Onboarding.read(freshDefaults()) == Onboarding())
    defaults.set(Data("not json".utf8), forKey: Onboarding.key)
    #expect(Onboarding.read(defaults) == Onboarding())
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
    #expect(PhoneAccess.pendant(hasPendant: false, bluetooth: .off, hasNone: true) == .skipped)
    #expect(PhoneAccess.pendant(hasPendant: false, bluetooth: .notAsked, hasNone: true) == .skipped)
    #expect(PhoneAccess.pendant.choices?.options[PhoneAccess.noPendantIndex].title == PhoneAccess.noPendant)
    #expect(Onboarding.leaveAny(PhoneAccess.allCases.count) == "Five things so I can help; leave any of them.")
    #expect(OnboardingStep.setupInterview.leftTitle == "Tell Life what’s going on")
    #expect(OnboardingStep.setupInterview.question == "Just talk. I’ll remember and help.")
}

@Test func theSetupInterviewIsTheOnlyPostAccessStepAsked() {
    var onboarding = Onboarding()
    onboarding.begin()
    #expect(OnboardingStep.allCases == [.setupInterview])
    #expect(onboarding.next() == .setupInterview)
    onboarding.answer(.setupInterview, isLeft: true)
    #expect(onboarding.next() == nil)
    onboarding.ask(again: .setupInterview)
    #expect(onboarding.next() == .setupInterview)
}

/// The words he sends while the setup interview asks and its question shows go on its own tab; with a turn on the
/// screen, or when none asks, they keep the thread's.
@Test func theSetupInterviewAsksOnItsOwnTabOnlyWhileItsQuestionShowsAndEveryOtherStepKeepsTheThreads() {
    let thread = MainSessionScreen(open: "life:card/a", tab: "thread")
    let interview = Onboarding.screen(thread, asking: .setupInterview, isOpeningShown: true)
    #expect(interview == MainSessionScreen(open: "life:card/a", tab: Onboarding.setupInterviewTab))
    // A turn on the screen: his words answer it, not the question it does not draw.
    #expect(Onboarding.screen(thread, asking: .setupInterview, isOpeningShown: false) == thread)
    #expect(Onboarding.screen(thread, asking: nil, isOpeningShown: true) == thread)
}
@Test func pendingAccessesAndStepsExcludeCompletedItems() {
    #expect(PhoneAccess.isPending(.notAsked))
    #expect(PhoneAccess.isPending(.half))
    #expect(PhoneAccess.isPending(.off))
    #expect(PhoneAccess.isPending(.limited(.whileOpen)))
    #expect(!PhoneAccess.isPending(.allowed))
    #expect(!PhoneAccess.isPending(.asked))
    #expect(!PhoneAccess.isPending(.skipped))

    var onboarding = Onboarding()
    #expect(onboarding.pendingSteps().isEmpty)
    onboarding.begin()
    #expect(onboarding.pendingSteps() == [.setupInterview])
    #expect(onboarding.pendingSteps(known: [.setupInterview]).isEmpty)
    onboarding.answer(.setupInterview, isLeft: true)
    #expect(onboarding.pendingSteps() == [.setupInterview])
    onboarding.answer(.setupInterview, isLeft: false)
    #expect(onboarding.pendingSteps().isEmpty)
}

@Test func theSetupPageNamesThePendantPickedFromItsChoices() {
    #expect(PhoneAccess.pendantName(pick: 0) == "Omi")
    #expect(PhoneAccess.pendantName(pick: 1) == "Limitless")
    #expect(PhoneAccess.pendantName(pick: PhoneAccess.noPendantIndex) == "Omi")
}

/// Regression case: ios-pendant-bluetooth-denied-skip
@Test func noPendantSkipsEvenWithBluetoothRefused() {
    #expect(PhoneAccess.pendant(hasPendant: false, bluetooth: .off, hasNone: true) == .skipped)
    #expect(PhoneAccess.pendant(hasPendant: false, bluetooth: .off, hasNone: false) == .off)
    #expect(PhoneAccess.pendant(hasPendant: true, bluetooth: .off, hasNone: true) == .allowed)
}

/// Regression case: ios-onboarding-completes-all-set
@Test func flowStaysUntilItIsCompleted() {
    var record = Onboarding()
    #expect(!record.showsFlow)
    record.begin()
    #expect(record.showsFlow, "every permission already granted must not unmount it before You’re all set")
    record.hasCompletedFlow = true
    #expect(!record.showsFlow)
}

@Test func oneThingIsSingular() {
    #expect(Onboarding.leaveAny(1) == "One thing so I can help; leave any of them.")
}

@Test func pendantPickMapsIndexWithoutStrings() {
    #expect(PhoneAccess.pendantPick(0) == .omi)
    #expect(PhoneAccess.pendantPick(1) == .limitless)
    #expect(PhoneAccess.pendantPick(PhoneAccess.noPendantIndex) == nil)
}

@Test func locationHalfStaysOffPostFlowCard() {
    #expect(PhoneAccess.isPending(.half))
    #expect(!PhoneAccess.location.isShownInCard(.half))
    #expect(PhoneAccess.location.isShownInCard(.notAsked))
    #expect(PhoneAccess.notifications.isShownInCard(.half))
}

/// The folded "2 things left" row counts only what is still left: two approved this sitting keep their checkmarks on
/// the card but are not left, so the row goes rather than opening on "You're all set".
@Test func whatIsLeftLeavesOutWhatHeApprovedThisSitting() {
    let all: [PhoneAccess] = [.notifications, .location, .microphone]
    let status: (PhoneAccess) -> PhoneAccess.Status = { $0 == .microphone ? .allowed : .notAsked }
    #expect(PhoneAccess.left(all, status: status, done: []) == [.notifications, .location])
    #expect(PhoneAccess.left(all, status: status, done: [.notifications, .location]).isEmpty)
}

@Test func interruptionsSaysWhenIOSKeepsLifeFromNotifying() {
    #expect(PhoneAccess.notificationsOff(.off) == "Off in iPhone Settings, so Life can’t notify you")
    #expect(PhoneAccess.notificationsOff(.notAsked) == "Not allowed yet, so Life can’t notify you")
    for status in [PhoneAccess.Status.allowed, .limited(.quiet)] {
        #expect(PhoneAccess.notificationsOff(status) == nil)
    }
}

/// Regression case: ios-setup-never-again. A phone that finished setup before this build, or that lost its pairing, never
/// sees it again; only another computer starts it over.
@Test func aFinishedPhoneIsNeverSentThroughSetupAgain() {
    let defaults = freshDefaults()
    // As the build before this one kept it.
    let kept = """
        {"isBegun":true,"hasCompletedFlow":true,"answered":["setupInterview"],"left":[],"hasNoPendant":true,
         "skippedAccesses":["pendant"]}
        """
    defaults.set(Data(kept.utf8), forKey: Onboarding.key)
    var record = Onboarding.read(defaults)
    #expect(record.isBegun && record.hasCompletedFlow && record.hasNoPendant, "a new field must not drop the record")
    record.begin(on: "key-a")
    #expect(!record.showsFlow && record.computer == "key-a")
    record.begin(on: "key-a")
    #expect(!record.showsFlow)

    record.laterPages = ["backup"]
    record.begin(on: "key-b")
    #expect(record.showsFlow && record.computer == "key-b")
    #expect(record.laterPages == nil && record.answered.isEmpty)
    #expect(record.hasNoPendant, "that he has none is about him, not the computer")

    // Paired by address first, then by a code that names the key.
    var windows = Onboarding()
    windows.begin(on: "https://life.example")
    windows.hasCompletedFlow = true
    windows.begin(on: "key-a")
    #expect(!windows.showsFlow && windows.computer == "key-a")
}

@Test func someoneInTheMiddleOfSetupGoesOn() {
    let defaults = freshDefaults()
    let kept = """
        {"isBegun":true,"hasCompletedFlow":false,"answered":[],"left":[],"hasNoPendant":false,
         "skippedAccesses":["health"]}
        """
    defaults.set(Data(kept.utf8), forKey: Onboarding.key)
    #expect(Onboarding.read(defaults).showsFlow)
}
