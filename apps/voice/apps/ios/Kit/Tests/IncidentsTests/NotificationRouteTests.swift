import Foundation
import Testing

@testable import Incidents

@Test func otherPayloadsOpenNothing() {
    #expect(NotificationRoute(userInfo: [:]) == nil)
    #expect(NotificationRoute(userInfo: ["voice": "processing"]) == nil)
    #expect(NotificationRoute(userInfo: ["lifelog": "processing"]) == nil)
    // An alert about nothing to name (`voice.waiting`): the Pendant's audio waits, nothing to open.
    #expect(
        NotificationRoute(userInfo: ["aps": ["alert": ["title": "Open Life", "body": "Audio waiting."]]]) == nil)
}

@Test func aNewCardOpensItsCardAndSeveralOpenTheInbox() {
    // As `apns.ts` sends it: the kind, the card's id, and no count (the badge is the phone's own read).
    let one: [AnyHashable: Any] = [
        "aps": [
            "alert": ["title": "Life needs your answer", "body": "Tap to see what it asks."],
            "thread-id": "life-decisions",
            "category": "life.decision",
        ],
        "kind": "decision.new", "pushId": "9f2c41d07ab35e68",
    ]
    #expect(NotificationRoute(userInfo: one) == .decision("9f2c41d07ab35e68", decision: nil, life: nil))
    // The card the service extension kept with it comes along, with its Life, so the tap shows it before any read.
    let kept = one.merging(["decision": "{\"ref\":\"c1\"}", "decisionLife": "https://life.example.test"]) { $1 }
    #expect(
        NotificationRoute(userInfo: kept)
            == .decision("9f2c41d07ab35e68", decision: "{\"ref\":\"c1\"}", life: "https://life.example.test"))
    // One delivered before 7 Dec 2026 kept it under its old keys.
    let old = one.merging(["card": "{\"ref\":\"c1\"}", "cardLife": "https://life.example.test"]) { $1 }
    #expect(
        NotificationRoute(userInfo: old)
            == .decision("9f2c41d07ab35e68", decision: "{\"ref\":\"c1\"}", life: "https://life.example.test"))
    // A thread id alone names nothing to open.
    #expect(NotificationRoute(userInfo: ["aps": ["thread-id": "life-decisions"]]) == nil)
}

@Test func cardsThatLeftTheInboxAreRemoved() {
    let gone: [AnyHashable: Any] = [
        "aps": ["content-available": 1], "kind": "decisions.removed",
        "removed": ["9f2c41d07ab35e68", "0123456789abcdef"],
    ]
    #expect(NotificationRoute(userInfo: gone) == .removed(["9f2c41d07ab35e68", "0123456789abcdef"]))
}

@Test func anAppointmentLifeAddedOpensItsEventSheet() {
    // As voice's `apnsRequestOf` sends it: `kind` and `pushId` beside `aps`, category `life.calendar`, no count.
    let added: [AnyHashable: Any] = [
        "aps": ["alert": ["title": "Life", "body": "Added to your calendar"], "category": "life.calendar"],
        "kind": "calendar.added", "pushId": "0123456789abcdef",
    ]
    #expect(NotificationRoute(userInfo: added) == .appointment("0123456789abcdef", kept: nil))
    // The appointment the service extension kept comes along, so the tap opens Calendar on it before any read.
    let kept = added.merging(["appointment": "{\"id\":\"a1\"}"]) { $1 }
    #expect(NotificationRoute(userInfo: kept) == .appointment("0123456789abcdef", kept: "{\"id\":\"a1\"}"))
}

@Test func aPendantAlertOpensThePendant() {
    // As `IncidentNotifier` posts it: no kind, no pushId, the Pendant route.
    let alert: [AnyHashable: Any] = ["route": NotificationRoute.pendantRoute]
    #expect(NotificationRoute(userInfo: alert) == .pendant)
}

@Test func aSpokenAsksReplyOpensTheThreadNeverACard() {
    // Every `thread.` kind — `thread.heard`, `thread.answered`, `thread.failed`: its `pushId` only collapses the last
    // into the newest; no category.
    for kind in ["thread.heard", "thread.answered", "thread.failed"] {
        let reply: [AnyHashable: Any] = [
            "aps": ["alert": ["title": "Life answered you", "body": "Tap to read the answer."]],
            "kind": kind, "pushId": "0123456789abcdef",
        ]
        #expect(NotificationRoute(userInfo: reply) == .inbox, "\(kind)")
    }
}

@Test func aReadyBackgroundPushOpensNothing() {
    // `voice.ready` only asks the app to collect what is ready: a background push, never shown, never tapped.
    #expect(NotificationRoute(userInfo: ["aps": ["content-available": 1], "kind": "voice.ready"]) == nil)
}
