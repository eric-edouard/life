@testable import LifeWire
import Foundation
import LifeNavigation
import Testing
import Wire

@Test func otherPayloadsOpenNothing() {
    #expect(NotificationRoute(userInfo: [:]) == nil)
    #expect(NotificationRoute(userInfo: ["voice": "processing"]) == nil)
    // An alert about nothing to name (`voice.waiting`): the Pendant's audio waits, nothing to open.
    #expect(
        NotificationRoute(userInfo: ["aps": ["alert": ["title": "Open Life", "body": "Audio waiting."]]]) == nil)
}

@Test func aNewCardOpensItsCard() {
    // As `apns.ts` sends it: the kind, the card's id, and no count (the badge is the phone's own read).
    let one: [AnyHashable: Any] = [
        "aps": [
            "alert": ["title": "Life needs your answer", "body": "Tap to see what it asks."],
            "thread-id": "life-requests-for-owner",
            "category": "life.requestForOwner",
        ],
        "kind": "requestForOwner.new", "pushId": "9f2c41d07ab35e68",
    ]
    #expect(NotificationRoute(userInfo: one) == .requestForOwner("9f2c41d07ab35e68", requestForOwner: nil, life: nil))
    // The card the service extension kept with it comes along, with its Life, so the tap shows it before any read.
    let kept = one.merging(["requestForOwner": "{\"ref\":\"c1\"}", "requestForOwnerLife": "https://life.example.test"])
    { $1 }
    #expect(
        NotificationRoute(userInfo: kept)
            == .requestForOwner(
                "9f2c41d07ab35e68", requestForOwner: "{\"ref\":\"c1\"}", life: "https://life.example.test"))
    // A thread id alone names nothing to open.
    #expect(NotificationRoute(userInfo: ["aps": ["thread-id": "life-requests-for-owner"]]) == nil)
}

@Test func cardsNoLongerOpenAreRemoved() {
    let gone: [AnyHashable: Any] = [
        "aps": ["content-available": 1], "kind": "requestsForOwner.removed",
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
    // The appointment the service extension kept comes along with its issuing pairing, so the tap opens Calendar on it
    // only under that exact pairing.
    let kept = added.merging([
        "appointment": "{\"id\":\"a1\"}", "requestForOwnerLife": "http://127.0.0.1:4242",
        "requestForOwnerClient": "client-a",
    ]) { $1 }
    #expect(
        NotificationRoute(userInfo: kept)
            == .appointment(
                "0123456789abcdef", kept: "{\"id\":\"a1\"}", life: "http://127.0.0.1:4242", client: "client-a"))
}

@Test func aPendantAlertOpensThePendant() {
    // As `IncidentNotifier` posts it: no kind, no pushId, the Pendant route.
    let alert: [AnyHashable: Any] = ["route": NotificationRoute.pendantRoute]
    #expect(NotificationRoute(userInfo: alert) == .pendant)
}

@Test func aSpokenAsksReplyPreservesTargetPushIdEntryIdAndPairingStamp() {
    for kind in ["thread.heard", "thread.answered", "thread.failed"] {
        let reply: [AnyHashable: Any] = [
            "aps": [
                "alert": ["title": "Life answered you", "body": "Tap to read the answer."],
                "category": "life.thread",
                "mutable-content": 1,
            ],
            "kind": kind,
            "pushId": "0123456789abcdef",
            "threadEntryId": 42,
            "requestForOwnerLife": "https://life.example.test",
            "requestForOwnerClient": "client-a",
        ]
        #expect(
            NotificationRoute(userInfo: reply)
                == .thread(
                    pushId: "0123456789abcdef", entryId: 42, life: "https://life.example.test", client: "client-a"),
            "\(kind)")
    }
}

@Test internal func threadNotificationBuildsPrivateLocalPreviewWithoutLeakingToAPNs() throws {
    let answeredJSON: String = """
        {
          "matchedEntryId": 77,
          "items": [{
            "kind": "entry", "id": 77, "at": "2026-12-16T10:00:00.000Z",
            "words": "When does my train leave?",
            "answer": "Your train to **Lyon** leaves at [18:42](life:cal_1).\\n```life:items\\n[\\"mat_1\\"]\\n```",
            "answeredAt": "2026-12-16T10:00:05.000Z",
            "error": null, "follows": null, "handed": [], "reactions": [], "refs": ["cal_1"]
          }]
        }
        """
    let read: ThreadRead = try ThreadRead.parsed(answeredJSON)
    let preview: ThreadNotification = try #require(ThreadNotification.of(kind: "thread.answered", read: read))
    #expect(preview.entryId == 77)
    #expect(preview.title == "Life")
    #expect(preview.body == "Your train to Lyon leaves at 18:42.")

    let runningJSON: String = """
        {
          "matchedEntryId": 78,
          "items": [{
            "kind": "entry", "id": 78, "at": "2026-12-16T10:01:00.000Z",
            "words": "Check my itinerary", "answer": null, "answeredAt": null, "error": null, "follows": null,
            "handed": [], "progress": { "verb": "Reading", "what": "your day", "at": "2026-12-16T10:01:01.000Z" },
            "reactions": [], "refs": []
          }]
        }
        """
    let runningRead: ThreadRead = try ThreadRead.parsed(runningJSON)
    let runningPreview: ThreadNotification = try #require(
        ThreadNotification.of(kind: "thread.heard", read: runningRead))
    #expect(runningPreview.entryId == 78)
    #expect(runningPreview.title == "Life heard you")
    #expect(runningPreview.body == "Reading your day")
}

@Test func aReadyBackgroundPushOpensNothing() {
    // `voice.ready` only asks the app to collect what is ready: a background push, never shown, never tapped.
    #expect(NotificationRoute(userInfo: ["aps": ["content-available": 1], "kind": "voice.ready"]) == nil)
}

/// Regression case `apns-wire-fixtures-route` (#1638): every APNs payload written by `apnsRequestOf` decodes to its
/// route in `NotificationRoute`, never relying solely on hand-written Swift dictionaries.
@Test internal func apnsWireFixturesDecodeEveryPushKind() throws {
    let raw: Any = try JSONSerialization.jsonObject(with: Data(wireText("apns-payloads.json").utf8))
    let payloads: [String: [AnyHashable: Any]] = try #require(raw as? [String: [AnyHashable: Any]])
    let expected: [String: NotificationRoute?] = [
        "calendar.added": .appointment("0123456789abcdef", kept: nil),
        "chat.message": .chatMessage(pushId: "9f2c41d07ab35e68", chatRef: nil, life: nil, client: nil),
        "chat.messages.removed": .chatMessagesRemoved(["9f2c41d07ab35e68", "0123456789abcdef"]),
        "exactAlert.matched": .exactAlert(pushId: "0123456789abcdef", life: nil, client: nil),
        "hostMove.started": .hostMove,
        "hostUpdate.available": .hostUpdate,
        "notifications.test": nil,
        "requestForOwner.new": .requestForOwner("9f2c41d07ab35e68", requestForOwner: nil, life: nil),
        "requestsForOwner.removed": .removed(["9f2c41d07ab35e68", "0123456789abcdef"]),
        "thread.answered": .thread(pushId: "0123456789abcdef", entryId: nil, life: nil, client: nil),
        "thread.failed": .thread(pushId: "0123456789abcdef", entryId: nil, life: nil, client: nil),
        "thread.heard": .thread(pushId: "0123456789abcdef", entryId: nil, life: nil, client: nil),
        "voice.ready": nil,
        "voice.waiting": nil,
    ]
    // The Live Activity's go to ActivityKit, never a notification: `LifeActivityPushContractTests` decodes them.
    let activities: Set<String> = ["heyLife.activity", "liveActivity", "liveActivity.typed"]
    #expect(Set(payloads.keys).subtracting(activities) == Set(expected.keys))
    for (kind, route) in expected {
        let userInfo: [AnyHashable: Any] = try #require(payloads[kind])
        #expect(NotificationRoute(userInfo: userInfo) == route, "\(kind)")
    }
    #expect(
        NotificationRoute(userInfo: ThreadNotification.localWakeUserInfo)
            == .thread(pushId: nil, entryId: nil, life: nil, client: nil))
}

@Test internal func exactAlertNotificationRoutesToMatchingMessage() throws {
    let chatJSON: String = """
        {"id":"alrt_0123456789ab","channel":"whatsapp","chat":"kit@s.whatsapp.net","eventId":"whatsapp:kit/m1",\
        "chatRef":"chat:whatsapp|kit@s.whatsapp.net","messageRef":"msg:whatsapp|whatsapp:kit/m1"}
        """
    let chatAlert: ExactAlertTarget = try JSONDecoder.wire.decode(ExactAlertTarget.self, from: Data(chatJSON.utf8))
    #expect(
        chatAlert.destination(allowsChat: true)
            == .chat(
                .chat(ChatRef(source: "whatsapp", key: "kit@s.whatsapp.net")),
                around: MessageRef(source: "whatsapp", id: "whatsapp:kit/m1")))
    #expect(chatAlert.destination(allowsChat: false) == .message("msg:whatsapp|whatsapp:kit/m1"))

    let mailJSON: String = """
        {"id":"alrt_abcdef012345","channel":"gmail","eventId":"gmail:m9",\
        "messageRef":"msg:gmail|gmail:m9"}
        """
    let mailAlert: ExactAlertTarget = try JSONDecoder.wire.decode(ExactAlertTarget.self, from: Data(mailJSON.utf8))
    #expect(mailAlert.destination(allowsChat: true) == .message("msg:gmail|gmail:m9"))
}

@Test func aComputerUpdateOpensUpdatesWithNothingToName() {
    #expect(
        NotificationRoute(userInfo: [
            "aps": ["alert": ["title": "Life update ready"]], "kind": "hostUpdate.available",
        ]) == .hostUpdate)
    #expect(NotificationRoute.hostUpdate.pushId == nil)
}

@Test func aHostMovePushOpensScannerWithZeroPII() {
    #expect(
        NotificationRoute(userInfo: [
            "aps": ["alert": ["title": "Moving your Life"]], "kind": "hostMove.started",
        ]) == .hostMove)
    #expect(NotificationRoute.hostMove.pushId == nil)
}

/// A chat draft's tap knows who it is for from the title he tapped; any other card's names no one.
@Test func aDraftReadyTapSaysWhoItIsFor() {
    let push: [AnyHashable: Any] = ["kind": "requestForOwner.new", "pushId": "9f2c41d07ab35e68"]
    #expect(
        NotificationRoute(userInfo: push, title: "Draft for Mai is ready")
            == .requestForOwner("9f2c41d07ab35e68", requestForOwner: nil, life: nil, draftFor: "Mai"))
    #expect(
        NotificationRoute(userInfo: push, title: "Confirm the Friday table?")
            == .requestForOwner("9f2c41d07ab35e68", requestForOwner: nil, life: nil))
}

@Test func chatMessageAndRemovalRoutesDecodeAndSpareResultNotices() {
    let messagePush: [AnyHashable: Any] = [
        "kind": "chat.message",
        "pushId": "0123456789abcdef",
        ChatMessageNotification.chatRefKey: "whatsapp:peer",
        OwnerRequestNotification.lifeKey: "https://life.example",
        OwnerRequestNotification.pairingKey: "client-1",
    ]
    #expect(
        NotificationRoute(userInfo: messagePush)
            == .chatMessage(
                pushId: "0123456789abcdef", chatRef: "whatsapp:peer",
                life: "https://life.example", client: "client-1"))

    let removalPush: [AnyHashable: Any] = [
        "kind": "chat.messages.removed",
        "removed": ["0123456789abcdef"],
    ]
    #expect(NotificationRoute(userInfo: removalPush) == .chatMessagesRemoved(["0123456789abcdef"]))
    #expect(NotificationRoute.isTakenByChatRemoval(messagePush, by: ["0123456789abcdef"], isResult: false))
    #expect(!NotificationRoute.isTakenByChatRemoval(messagePush, by: ["0123456789abcdef"], isResult: true))
    #expect(!NotificationRoute.isTakenByChatRemoval(messagePush, by: ["fedcba9876543210"], isResult: false))
}

@Test func chatMessageNotificationFormattingMatchesUISpec() throws {
    let oneToOneJSON = #"""
        {
          "pushId": "0123456789abcdef",
          "chatRef": "whatsapp:peer",
          "source": "whatsapp",
          "networkLabel": "WhatsApp",
          "name": "Maya",
          "isGroup": false,
          "unreadNewCount": 1,
          "canSend": true,
          "isAlreadyRead": false,
          "messages": [
            { "id": "m1", "at": "2026-12-28T10:00:00Z", "fromMe": false, "kind": "text", "senderName": "Maya", "text": "See you at 8" }
          ]
        }
        """#
    let oneToOne = try ChatMessageNotificationPayload.parsed(oneToOneJSON)
    let copy1 = ChatMessageNotification.formatted(oneToOne)
    #expect(copy1.title == "Maya on WhatsApp")
    #expect(copy1.body == "See you at 8")

    let groupJSON = #"""
        {
          "pushId": "0123456789abcdef",
          "chatRef": "whatsapp:group",
          "source": "whatsapp",
          "networkLabel": "WhatsApp",
          "name": "Weekend",
          "isGroup": true,
          "unreadNewCount": 3,
          "canSend": true,
          "isAlreadyRead": false,
          "messages": [
            { "id": "m1", "at": "2026-12-28T10:00:00Z", "fromMe": false, "kind": "text", "senderName": "Ben", "text": "First message that is definitely much longer than forty characters long" },
            { "id": "m2", "at": "2026-12-28T10:01:00Z", "fromMe": false, "kind": "voice", "senderName": "Ada", "text": "", "voiceDurationMs": 24000 },
            { "id": "m3", "at": "2026-12-28T10:02:00Z", "fromMe": false, "kind": "text", "senderName": "Ben", "text": "On my way" }
          ]
        }
        """#
    let group = try ChatMessageNotificationPayload.parsed(groupJSON)
    let copy2 = ChatMessageNotification.formatted(group)
    #expect(copy2.title == "Weekend on WhatsApp")
    #expect(copy2.body == "Ben: On my way", "the message that just came, never the ones before it")

    let answered = groupJSON.replacing(
        #""kind": "text", "senderName": "Ben", "text": "On my way""#,
        with: #""kind": "call", "call": { "missed": false, "video": false }, "senderName": "Ben", "text": "Call""#)
    let afterCall = ChatMessageNotification.formatted(try .parsed(answered))
    #expect(afterCall.body == "Ada: Voice message, 0:24", "an answered call is no news")

    func title(name: String, app: String) throws -> String {
        let json = oneToOneJSON.replacing(#""name": "Maya""#, with: #""name": "\#(name)""#)
            .replacing(#""networkLabel": "WhatsApp""#, with: #""networkLabel": "\#(app)""#)
        return ChatMessageNotification.title(of: try .parsed(json))
    }
    #expect(try title(name: "", app: "WhatsApp") == "WhatsApp")
    #expect(try title(name: "Maya", app: "") == "Maya")
    #expect(try title(name: "", app: "") == "New message")

    let reactionJSON = #"""
        {
          "pushId": "0123456789abcdef",
          "chatRef": "whatsapp:peer",
          "source": "whatsapp",
          "networkLabel": "WhatsApp",
          "name": "Maya",
          "isGroup": false,
          "unreadNewCount": 0,
          "canSend": true,
          "isAlreadyRead": false,
          "messages": [],
          "reaction": { "emoji": "❤️", "senderName": "Maya", "onText": "See you at 8", "at": "2026-12-28T10:03:00Z" }
        }
        """#
    let reaction = try ChatMessageNotificationPayload.parsed(reactionJSON)
    #expect(ChatMessageNotification.formatted(reaction).body == "Reacted ❤️ to “See you at 8”")
}

@Test func foregroundRouterToastsSameBodyChatMessagesWithDistinctMessageIDs() {
    var router = ForegroundNotificationRouter()
    let now = Date(timeIntervalSince1970: 1_766_900_000)
    let route = NotificationRoute.chatMessage(
        pushId: "0123456789abcdef", chatRef: "chat:whatsapp|peer", life: nil, client: nil)
    let context = ForegroundNotificationRouter.Context(
        isOnMainThread: true, isChatDestinationVisible: false, isCardDestinationVisible: false,
        isPendantVisible: false, isHostUpdatesVisible: false, isSpokenListeningToastShown: false,
        didShowInlineRing: false)
    let first = ForegroundNotificationRouter.Event(
        identifier: "req-1", title: "Maya", subtitle: "WhatsApp", body: "Ok",
        route: route, kind: "chat.message", cardRef: nil, cardVersion: "msg:whatsapp|1",
        reminderID: nil, isLocalRing: false, isHeyLifeLocal: false, isMacReach: false,
        isResultReplacement: false, isDraftReady: false, isPairingMismatched: false, isHiddenSubject: false)
    let second = ForegroundNotificationRouter.Event(
        identifier: "req-2", title: "Maya", subtitle: "WhatsApp", body: "Ok",
        route: route, kind: "chat.message", cardRef: nil, cardVersion: "msg:whatsapp|2",
        reminderID: nil, isLocalRing: false, isHeyLifeLocal: false, isMacReach: false,
        isResultReplacement: false, isDraftReady: false, isPairingMismatched: false, isHiddenSubject: false)

    let d1 = router.decide(first, context: context, now: now)
    let d2 = router.decide(second, context: context, now: now.addingTimeInterval(5))
    #expect(d1.toast != nil)
    #expect(d2.toast != nil)
    #expect(!d1.isDuplicate)
    #expect(!d2.isDuplicate)
}
