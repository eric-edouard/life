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
    #expect(onboarding.left == [.setupInterview] && onboarding.next() == nil)
    onboarding.answer(.setupInterview, isLeft: false)
    #expect(onboarding.left.isEmpty && onboarding.answered == [.setupInterview])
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
    // The pendant: paired first, then Bluetooth refused, then no pendant.
    #expect(PhoneAccess.pendant(hasPendant: true, bluetooth: .off, hasNone: true) == .allowed)
    #expect(PhoneAccess.pendant(hasPendant: false, bluetooth: .off, hasNone: true) == .skipped)
    #expect(PhoneAccess.pendant(hasPendant: false, bluetooth: .notAsked, hasNone: true) == .skipped)
    #expect(PhoneAccess.pendant.choices?.options[PhoneAccess.noPendantIndex].title == PhoneAccess.noPendant)
    #expect(OnboardingStep.setupInterview.question == "Just talk. I’ll remember and help.")
}

@Test func theSetupInterviewIsTheOnlyPostAccessStepAsked() {
    var onboarding = Onboarding()
    onboarding.begin()
    #expect(OnboardingStep.allCases == [.setupInterview])
    #expect(onboarding.next() == .setupInterview)
    onboarding.answer(.setupInterview, isLeft: true)
    #expect(onboarding.next() == nil)
}

/// The words he sends while the setup interview asks and its question shows go on its own tab; with a turn on the
/// screen, or when none asks, they keep the thread's.
@Test func theSetupInterviewAsksOnItsOwnTabOnlyWhileItsQuestionShowsAndEveryOtherStepKeepsTheThreads() {
    let thread = MainSessionScreen(open: "life:card/a", tab: "thread")
    let interview = Onboarding.screen(thread, asking: .setupInterview, isQuestionShown: true)
    #expect(interview == MainSessionScreen(open: "life:card/a", tab: Onboarding.setupInterviewTab))
    // A turn on the screen: his words answer it, not the question it does not draw.
    #expect(Onboarding.screen(thread, asking: .setupInterview, isQuestionShown: false) == thread)
    #expect(Onboarding.screen(thread, asking: nil, isQuestionShown: true) == thread)
}
@Test func pendingAccessesExcludeCompletedOnes() {
    #expect(PhoneAccess.isPending(.notAsked))
    #expect(PhoneAccess.isPending(.half))
    #expect(PhoneAccess.isPending(.off))
    #expect(PhoneAccess.isPending(.limited(.whileOpen)))
    #expect(!PhoneAccess.isPending(.allowed))
    #expect(!PhoneAccess.isPending(.asked))
    #expect(!PhoneAccess.isPending(.skipped))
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

/// Regression case: ios-setup-reopen-no-replay. Opened again from Settings, setup starts over and never comes back by
/// itself, closed half way or not.
@Test func reopenedSetupStartsOverAndNeverReplays() {
    var record = Onboarding()
    record.begin(on: "key-a")
    record.page = SetupPage.place.rawValue
    record.laterPages = [SetupPage.health.rawValue]
    record.reopen()
    #expect(!record.showsFlow)
    #expect(record.page == nil && record.laterPages == nil && record.computer == "key-a")
}

@Test func pendantPickMapsIndexWithoutStrings() {
    #expect(PhoneAccess.pendantPick(0) == .omi)
    #expect(PhoneAccess.pendantPick(1) == .limitless)
    #expect(PhoneAccess.pendantPick(PhoneAccess.noPendantIndex) == nil)
}

@Test func locationHalfIsNotLeftToDo() {
    #expect(PhoneAccess.isPending(.half))
    #expect(!PhoneAccess.location.isLeftToDo(.half))
    #expect(PhoneAccess.location.isLeftToDo(.notAsked))
    #expect(PhoneAccess.notifications.isLeftToDo(.half))
}

@Test func interruptionsSaysWhenIOSKeepsLifeFromNotifying() {
    for settings in ["iPhone Settings", "System Settings"] {
        #expect(
            PhoneAccess.notificationsOff(.off, in: settings) == "Off in \(settings), so Life can’t notify you")
    }
    #expect(
        PhoneAccess.notificationsOff(.notAsked, in: "System Settings") == "Not allowed yet, so Life can’t notify you")
    for status in [PhoneAccess.Status.allowed, .limited(.quiet)] {
        #expect(PhoneAccess.notificationsOff(status, in: "System Settings") == nil)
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
    var record = Onboarding.read(defaults)
    #expect(record.showsFlow)
    // Their "Not now" waits at the end of the day; the pendant he has none of stays out.
    record.skippedAccesses.insert(.pendant)
    record.leaveSkippedForLater()
    #expect(record.laterPages == ["health"] && record.skippedAccesses == [.pendant])
}

@Test func firstConversationWaitsForAIAvailabilityAndNotificationsDropStaleCallPromise() {
    var record = Onboarding()
    record.begin()
    #expect(record.asksInterview(isThreadEmpty: true, isAskedFor: false, canAnswer: true))
    #expect(!record.asksInterview(isThreadEmpty: true, isAskedFor: false, canAnswer: false))
    #expect(!record.asksInterview(isThreadEmpty: false, isAskedFor: true, canAnswer: false))
    let notificationChoices = PhoneAccess.notifications.choices?.options.map(\.title) ?? []
    #expect(!notificationChoices.contains { $0.localizedCaseInsensitiveContains("call") })
}

@Test func recordingPrivacyAnswerPersistsAcrossReload() {
    let defaults = freshDefaults()
    var record = Onboarding()
    record.begin()
    record.hasAnsweredRecordingPrivacy = true
    record.save(defaults)
    #expect(Onboarding.read(defaults).hasAnsweredRecordingPrivacy == true)
}

/// A transfer brings the finished record to a new phone, and nothing that was allowed or typed on the old one.
@Test func aMovedPhoneIsSetUpAgainAndKeepsWhatHeSaidOfHimself() {
    var record = Onboarding()
    record.begin(on: "key-a", phone: "old phone")
    (record.hasCompletedFlow, record.hasNoPendant, record.hasAnsweredRecordingPrivacy) = (true, true, true)
    record.skippedAccesses = [.pendant, .health]
    record.laterPages = [SetupPage.health.rawValue]
    record.answer(.setupInterview, isLeft: false)

    // Paired again on the same phone, or on one whose stamp can't be read: still finished.
    for phone in ["old phone", nil] {
        record.begin(on: "key-a", phone: phone)
        #expect(!record.showsFlow && record.phone == "old phone")
    }

    record.begin(on: "key-a", phone: "new phone")
    #expect(record.showsFlow && record.laterPages == nil && record.skippedAccesses == [.pendant])
    #expect(record.hasNoPendant && record.hasAnsweredRecordingPrivacy == true && record.next() == nil)
    // Once: the new phone is now the one it was answered on.
    record.hasCompletedFlow = true
    record.begin(on: "key-a", phone: "new phone")
    #expect(!record.showsFlow)

    // Finished before phones were told apart, and unpaired: a moved one.
    var unstamped = Onboarding()
    unstamped.begin(on: "key-a")
    unstamped.hasCompletedFlow = true
    unstamped.begin(on: "key-a", phone: "new phone")
    #expect(unstamped.showsFlow)
}
