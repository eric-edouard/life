import Foundation
import LifeNavigation
import LifeWire
import Testing

private let baseTime = Date(timeIntervalSince1970: 1_760_000_000)

@Test func draftReadyInActiveRoomUpdatesInlineWithoutToastOrSound() {
    var router = ForegroundNotificationRouter()
    let event = ForegroundNotificationRouter.Event(
        identifier: "push-draft-1",
        title: "Draft for Person A is ready",
        body: "See you at 7",
        route: .requestForOwner("push-draft-1", requestForOwner: nil, life: nil, draftFor: "Person A"),
        cardRef: "req_1",
        cardVersion: "v1",
        isDraftReady: true
    )

    let activeRoom = router.decide(event, context: .init(isChatDestinationVisible: true), now: baseTime)
    #expect(activeRoom.toast == nil)
    #expect(!activeRoom.shouldPlaySystemSound)
    #expect(!activeRoom.isDuplicate)
}

@Test func draftReadyForUnrelatedRoomPostsSingleToastWithoutLeakingBody() {
    var router = ForegroundNotificationRouter()
    let route = NotificationRoute.requestForOwner("push-draft-2", requestForOwner: nil, life: nil, draftFor: "Person B")
    let event = ForegroundNotificationRouter.Event(
        identifier: "push-draft-2",
        title: "Draft for Person B is ready",
        body: "Private draft message text",
        route: route,
        cardRef: "req_2",
        cardVersion: "v1",
        isDraftReady: true
    )

    let unrelatedRoom = router.decide(event, context: .init(isChatDestinationVisible: false), now: baseTime)
    #expect(!unrelatedRoom.shouldPlaySystemSound)
    #expect(
        unrelatedRoom.toast
            == .init(
                subjectKey: "card:req_2", kind: .draftReady, title: "Draft for Person B is ready", detail: nil,
                route: route))
}

@Test func duplicateCardSameVersionIsSuppressedWhileNewVersionUpdatesInPlace() {
    var router = ForegroundNotificationRouter()
    let route = NotificationRoute.requestForOwner("push-card-1", requestForOwner: nil, life: nil)
    let v1 = ForegroundNotificationRouter.Event(
        identifier: "push-card-1",
        title: "Confirm booking?",
        body: "Table for two",
        route: route,
        cardRef: "req_3",
        cardVersion: "v1"
    )

    let first = router.decide(v1, context: .init(), now: baseTime)
    #expect(first.toast?.subjectKey == "card:req_3")

    let duplicate = router.decide(v1, context: .init(), now: baseTime.addingTimeInterval(5))
    #expect(duplicate.isDuplicate)
    #expect(duplicate.toast == nil)
    #expect(!duplicate.shouldPlaySystemSound)

    var v2 = v1
    v2.cardVersion = "v2"
    v2.title = "Confirm updated booking?"
    let updated = router.decide(v2, context: .init(), now: baseTime.addingTimeInterval(10))
    #expect(!updated.isDuplicate)
    #expect(updated.toast?.subjectKey == "card:req_3")
    #expect(updated.toast?.title == "Confirm updated booking?")
}

@Test func heyLifeAndThreadRoutingRespectsMainThreadAndSpokenToast() {
    var router = ForegroundNotificationRouter()

    // Local Hey Life fallback never double-toasts in foreground.
    let localWake = ForegroundNotificationRouter.Event(
        identifier: ThreadNotification.localWakeId,
        title: "Heard you",
        body: "Listening…",
        route: .thread(),
        kind: "thread.heard",
        isHeyLifeLocal: true
    )
    let localDecision = router.decide(localWake, context: .init(isOnMainThread: false), now: baseTime)
    #expect(localDecision == .silent)

    // Remote thread.heard while SpokenListeningToast is already showing produces no second toast.
    let heard = ForegroundNotificationRouter.Event(
        identifier: "push-heard-1",
        title: "On it.",
        route: .thread(pushId: "push-heard-1"),
        kind: "thread.heard"
    )
    let whileListening = router.decide(
        heard, context: .init(isOnMainThread: false, isSpokenListeningToastShown: true), now: baseTime)
    #expect(whileListening.toast == nil)
    #expect(!whileListening.shouldPlaySystemSound)

    // thread.answered on main thread updates inline; away from main thread shows one toast without system sound.
    let answered = ForegroundNotificationRouter.Event(
        identifier: "push-ans-1",
        title: "Answered",
        body: "Your flight leaves at 14:20.",
        route: .thread(pushId: "push-ans-1"),
        kind: "thread.answered"
    )
    let onMain = router.decide(answered, context: .init(isOnMainThread: true), now: baseTime)
    #expect(onMain.toast == nil)
    #expect(!onMain.shouldPlaySystemSound)

    let answeredAway = ForegroundNotificationRouter.Event(
        identifier: "push-ans-2",
        title: "Answered",
        body: "Rain starts around 5 PM.",
        route: .thread(pushId: "push-ans-2"),
        kind: "thread.answered"
    )
    let away = router.decide(answeredAway, context: .init(isOnMainThread: false), now: baseTime)
    #expect(!away.shouldPlaySystemSound)
    #expect(away.toast?.kind == .heyLife)
    #expect(away.toast?.detail == "Rain starts around 5 PM.")
}

@Test func remindersKeepSoundAndDeduplicateLocalAndRemoteDelivery() {
    var router = ForegroundNotificationRouter()
    let localRing = ForegroundNotificationRouter.Event(
        identifier: "local-ring-1",
        title: "Call Contact C",
        body: "Reminder",
        route: .thread(),
        kind: "thread.reminder",
        reminderID: "rem_42",
        isLocalRing: true
    )

    // Away from main thread (e.g., in an active chat): plays reminder sound and shows one toast.
    let first = router.decide(localRing, context: .init(isOnMainThread: false), now: baseTime)
    #expect(first.shouldPlaySystemSound)
    #expect(first.toast?.subjectKey == "reminder:rem_42")
    #expect(first.toast?.kind == .reminder)

    // Remote push for the same reminder shortly after is deduplicated (no second toast or sound).
    let remoteRing = ForegroundNotificationRouter.Event(
        identifier: "push-rem-42",
        title: "Call Contact C",
        body: "Reminder",
        route: .thread(pushId: "push-rem-42"),
        kind: "thread.answered",
        reminderID: "rem_42",
        isLocalRing: false
    )
    let second = router.decide(remoteRing, context: .init(isOnMainThread: false), now: baseTime.addingTimeInterval(3))
    #expect(second.isDuplicate)
    #expect(second.toast == nil)
    #expect(!second.shouldPlaySystemSound)

    // On main thread with inline ring shown: sound only, no toast.
    let inlineRing = ForegroundNotificationRouter.Event(
        identifier: "local-ring-2",
        title: "Take vitamins",
        route: .thread(),
        reminderID: "rem_99",
        isLocalRing: true
    )
    let inlineDecision = router.decide(
        inlineRing, context: .init(isOnMainThread: true, didShowInlineRing: true), now: baseTime)
    #expect(inlineDecision.shouldPlaySystemSound)
    #expect(inlineDecision.toast == nil)
}

@Test func visibleDestinationsAndPrivacyGatesSuppressForegroundToasts() {
    var router = ForegroundNotificationRouter()

    // Pendant screen in front suppresses pendant alert toast; away shows one.
    let pendant = ForegroundNotificationRouter.Event(
        identifier: "batteryLow",
        title: "Pendant battery low",
        route: .pendant
    )
    #expect(router.decide(pendant, context: .init(isPendantVisible: true), now: baseTime).toast == nil)
    let pendantAway = router.decide(
        pendant, context: .init(isPendantVisible: false), now: baseTime.addingTimeInterval(65))
    #expect(pendantAway.toast?.kind == .pendant)

    // Host updates page in front or main thread (Variant B chat row) suppresses hostUpdate toast.
    let update = ForegroundNotificationRouter.Event(
        identifier: "host-update",
        title: "Update available",
        route: .hostUpdate
    )
    #expect(router.decide(update, context: .init(isHostUpdatesVisible: true), now: baseTime).toast == nil)
    #expect(
        router.decide(update, context: .init(isOnMainThread: true), now: baseTime.addingTimeInterval(65)).toast == nil)

    // Mac reach is owned by ConnectionToast.
    let macReach = ForegroundNotificationRouter.Event(
        identifier: "macReach",
        title: "Your computer isn’t answering",
        isMacReach: true
    )
    #expect(router.decide(macReach, context: .init(), now: baseTime) == .silent)

    // V10 privacy scope: hidden subject suppresses toast and sound even for a reminder.
    let hiddenReminder = ForegroundNotificationRouter.Event(
        identifier: "rem-hidden",
        title: "Hidden reminder",
        route: .thread(),
        reminderID: "rem_hidden",
        isLocalRing: true,
        isHiddenSubject: true
    )
    #expect(router.decide(hiddenReminder, context: .init(), now: baseTime) == .silent)

    // Mismatched pairing suppresses toast and sound.
    let mismatched = ForegroundNotificationRouter.Event(
        identifier: "push-other-pairing",
        title: "Draft for Contact D is ready",
        route: .requestForOwner("push-other-pairing", requestForOwner: nil, life: "https://other.example"),
        isDraftReady: true,
        isPairingMismatched: true
    )
    #expect(router.decide(mismatched, context: .init(), now: baseTime) == .silent)
}

@Test func draftWithoutTitleDoesNotUsePrivateTextAsTitle() {
    var router = ForegroundNotificationRouter()
    let event = ForegroundNotificationRouter.Event(
        identifier: "empty", title: "", body: "Private text",
        route: .requestForOwner("empty", requestForOwner: nil, life: nil, draftFor: nil),
        isDraftReady: true)
    let decision = router.decide(event, context: .init(), now: baseTime)
    #expect(decision.toast?.title == "Draft ready")
    #expect(decision.toast?.detail == nil)
}

@Test(arguments: [false, true], [false, true])
func onlyAnActiveUncoveredThreadSuppressesItsAnswer(isMac: Bool, isTopLayer: Bool) {
    let answer = ForegroundNotificationRouter.Event(
        identifier: "answer", title: "Answered", route: .thread(pushId: "answer"), kind: "thread.answered")
    for (phase, active, inactive) in [("active", true, false), ("inactive", false, true), ("background", false, false)]
    {
        let visibility = LiveReadVisibility(isActive: active, isInactive: inactive, isMac: isMac)
        let onThread = visibility.isOnMainThread(isTopLayer: isTopLayer)
        var router = ForegroundNotificationRouter()
        let decision = router.decide(answer, context: .init(isOnMainThread: onThread), now: baseTime)
        #expect((decision.toast == nil) == (active && isTopLayer), "phase: \(phase)")
    }
}
