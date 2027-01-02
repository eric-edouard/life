import Foundation
import Glance
import LifeThreadState
import LifeWire
import Testing
import Wire

private let t0 = Date(timeIntervalSince1970: 1_750_000_000)

private func decodeCard(
    pushId: String, title: String = "Book the movers for Saturday",
    optionsJSON: String = "[]", extra: String = ""
) throws -> RequestForOwner {
    let json = requestForOwnerJSON(pushId: pushId, title: title, extra: extra)
        .replacingOccurrences(of: #""options":[]"#, with: #""options":\#(optionsJSON)"#)
    return try JSONDecoder.wire.decode(RequestForOwner.self, from: Data(json.utf8))
}

@Suite struct WatchSnapshotModelTests {
    @Test func freshnessWindowsAndDropBoundaries() {
        let card = WatchCard(ref: "req-1", title: "Confirm dinner", canLater: true)
        let event = WatchEvent(title: "Dinner with Jonas", startsAt: t0 + 3 * 3600, place: "Bistro")
        let snapshot = WatchSnapshot(
            sequence: 10,
            sentAt: t0,
            cardsReadAt: t0,
            waitingCount: 1,
            cards: [card],
            nextEventReadAt: t0,
            nextEvent: event,
            workReadAt: t0,
            working: ["Checking flights"]
        )

        // Fresh (< 1h): everything visible, cards not stale.
        #expect(snapshot.visibleCards(now: t0 + 1800) == [card])
        #expect(snapshot.visibleWaitingCount(now: t0 + 1800) == 1)
        #expect(!snapshot.isCardsStale(now: t0 + 1800))
        #expect(snapshot.visibleEvent(now: t0 + 1800) == event)
        #expect(snapshot.visibleWork(now: t0 + 1800) == ["Checking flights"])

        // Between 1h and 12h: cards stale but visible; work dropped.
        let at2h = t0 + 2 * 3600
        #expect(snapshot.visibleCards(now: at2h) == [card])
        #expect(snapshot.isCardsStale(now: at2h))
        #expect(snapshot.visibleWork(now: at2h).isEmpty)
        #expect(snapshot.visibleEvent(now: at2h) == event)

        // Event hidden once it has started.
        #expect(snapshot.visibleEvent(now: t0 + 3 * 3600) == nil)

        // At 12h: cards and event dropped.
        let at12h = t0 + WatchSnapshot.droppedAfter
        #expect(snapshot.visibleCards(now: at12h).isEmpty)
        #expect(snapshot.visibleWaitingCount(now: at12h) == nil)
        #expect(!snapshot.isCardsStale(now: at12h))
        #expect(snapshot.visibleEvent(now: at12h) == nil)
    }

    @Test func monotonicOrderingAndClearedWipePreventStaleResurrection() {
        let first = WatchSnapshot(sequence: 10, sentAt: t0, cardsReadAt: t0, waitingCount: 1)
        let cleared = WatchSnapshot.cleared(sequence: 11, sentAt: t0 + 5)
        let stale = WatchSnapshot(sequence: 9, sentAt: t0 + 100, cardsReadAt: t0, waitingCount: 2)

        #expect(WatchSnapshot.shouldAccept(first, over: nil))
        #expect(!WatchSnapshot.shouldAccept(first, over: first))
        #expect(WatchSnapshot.shouldAccept(cleared, over: first))
        #expect(!WatchSnapshot.shouldAccept(stale, over: cleared))
        #expect(!WatchSnapshot.shouldAccept(first, over: cleared))
        #expect(cleared.visibleCards(now: t0 + 5).isEmpty)
        #expect(cleared.visibleWaitingCount(now: t0 + 5) == nil)
    }

    /// The Watch says "Nothing’s waiting" on a count of zero alone.
    @Test func anEmptyListIsNeverMistakenForNoNews() {
        let empty = WatchSnapshot(sequence: 1, sentAt: t0, cardsReadAt: t0, waitingCount: 0)
        #expect(empty.visibleWaitingCount(now: t0) == 0)
        #expect(empty.visibleWaitingCount(now: t0 + WatchSnapshot.droppedAfter) == nil)
        #expect(WatchSnapshot(sequence: 1, sentAt: t0).visibleWaitingCount(now: t0) == nil)
    }

    @Test func cleanAndSensitiveCardFactoryStripDraftAndActions() {
        #expect(WatchSnapshot.clean("  Hello\u{0007}\n  world\t! ", maxChars: 20) == "Hello world !")
        #expect(WatchSnapshot.clean("abcdefghij", maxChars: 6) == "abcde…")

        let sensitive = WatchSnapshot.card(
            ref: "req-sec",
            title: "Sign in",
            cardVersion: "v1",
            hasDraft: true,
            recipient: "Bank",
            draft: "secret-code-1234",
            deadline: t0 + 600,
            isSensitive: true,
            canSend: true,
            canReply: true,
            canLater: true
        )
        #expect(sensitive.isSensitive)
        #expect(!sensitive.hasDraft)
        #expect(sensitive.recipient == nil)
        #expect(sensitive.draftPreview == nil)
        #expect(!sensitive.canSend)
        #expect(!sensitive.canReply)
        #expect(!sensitive.canLater)
    }
}

@Suite struct WatchSnapshotFilterTests {
    private static let sendOptions = #"[{"id":"send","label":"Send","outgoing":true}]"#

    @Test func sensitiveCardsAreAlwaysRedactedAndUnanswerableOnWatch() throws {
        let signIn = try decodeCard(
            pushId: "0001", title: "Sign in to portal",
            optionsJSON: #"[{"id":"signin","label":"Sign in","signsIn":true}]"#,
            extra: #","draft":{"to":"Nora","channel":"whatsapp","text":"hi"}"#
        )
        let admin = try decodeCard(
            pushId: "0002", title: "Run admin tool",
            optionsJSON: #"[{"id":"run","label":"Run once","runsAdmin":true}]"#
        )
        let faceID = try decodeCard(
            pushId: "0003", title: "Confirm it is you",
            optionsJSON: #"[{"id":"ok","label":"Confirm","verifiesOwner":true}]"#
        )
        let unlock = try decodeCard(
            pushId: "0004", title: "Unlock your Mac",
            optionsJSON: #"[{"id":"unlock","label":"Unlock","unlocksHost":true}]"#
        )

        for raw in [signIn, admin, faceID, unlock] {
            #expect(WatchSnapshotBuilder.isSensitiveCard(raw))
            #expect(!WatchSnapshotBuilder.canSendOnWatch(raw))
            let built = WatchSnapshotBuilder.watchCard(for: raw)
            #expect(built.isSensitive)
            #expect(!built.hasDraft)
            #expect(built.recipient == nil)
            #expect(built.draftPreview == nil)
            #expect(!built.canSend)
            #expect(!built.canReply)
            #expect(!built.canLater)
        }
    }

    @Test func plainShortChatDraftAllowsWatchSendWhileTruncatedOrComplexDraftsRequirePhone() throws {
        let shortChat = try decodeCard(
            pushId: "0010", title: "Reply to Nora",
            optionsJSON: Self.sendOptions,
            extra: #","draft":{"to":"Nora","channel":"whatsapp","text":"On my way."}"#
        )
        let builtShort = WatchSnapshotBuilder.watchCard(for: shortChat)
        #expect(!builtShort.isSensitive)
        #expect(builtShort.hasDraft)
        #expect(builtShort.recipient == "Nora on WhatsApp")
        #expect(builtShort.draftPreview == "On my way.")
        #expect(builtShort.canSend)
        #expect(builtShort.canReply)
        #expect(builtShort.canLater)

        // Draft longer than WatchSnapshot.maxDraftChars is clipped in preview and NEVER sendable from Watch.
        let longText = String(repeating: "a", count: WatchSnapshot.maxDraftChars + 10)
        let longChat = try decodeCard(
            pushId: "0011", title: "Long reply",
            optionsJSON: Self.sendOptions,
            extra: #","draft":{"to":"Nora","channel":"whatsapp","text":"\#(longText)"}"#
        )
        let builtLong = WatchSnapshotBuilder.watchCard(for: longChat)
        #expect(!WatchSnapshotBuilder.canSendOnWatch(longChat))
        #expect(!builtLong.canSend)
        #expect(builtLong.draftPreview?.hasSuffix("…") == true)

        // Guessed recipient cannot be sent from Watch and shows "~ " prefix.
        let guessed = try decodeCard(
            pushId: "0012", title: "Reply to Jonas",
            optionsJSON: Self.sendOptions,
            extra:
                #","confirm":[\#(requestForOwnerJSON(pushId: "9999"))],"draft":{"to":"Jonas","channel":"whatsapp","text":"See you at 8"}"#
        )
        let builtGuessed = WatchSnapshotBuilder.watchCard(for: guessed)
        #expect(!builtGuessed.canSend)
        #expect(builtGuessed.recipient == "~ Jonas on WhatsApp")

        // Mail, mentions, sendBlocked drafts and ones someone's message stopped cannot be sent from Watch.
        let mail = try decodeCard(
            pushId: "0013", title: "Send email",
            optionsJSON: Self.sendOptions,
            extra: #","draft":{"to":"nora@example.com","from":"me@example.com","text":"Sounds good."}"#
        )
        let withMention = try decodeCard(
            pushId: "0014", title: "Group reply",
            optionsJSON: Self.sendOptions,
            extra: #","draft":{"to":"Team","channel":"whatsapp","text":"Hi @Jonas","mentions":[{"name":"Jonas"}]}"#
        )
        let blocked = try decodeCard(
            pushId: "0015", title: "Copy draft",
            optionsJSON: Self.sendOptions,
            extra: #","draft":{"to":"Nora","channel":"whatsapp","text":"Hi","sendBlocked":"Copy only"}"#
        )
        let wroteSince = try decodeCard(
            pushId: "0016", title: "Reply to Nora",
            optionsJSON: Self.sendOptions,
            extra: #","draft":{"to":"Nora","channel":"whatsapp","text":"Hi"}"#
                + #","blockedBy":{"at":"2026-12-27T10:05:00Z","by":"Nora","text":"Actually 8pm"}"#
        )
        for raw in [mail, withMention, blocked, wroteSince] {
            #expect(!WatchSnapshotBuilder.canSendOnWatch(raw))
            #expect(!WatchSnapshotBuilder.watchCard(for: raw).canSend)
        }
    }

    @Test func nonSensitiveQuestionAllowsReplyAndLaterOnlyAndHiddenInLifeReturnsNil() throws {
        let question = try decodeCard(pushId: "0020", title: "Book Saturday?")
        let built = WatchSnapshotBuilder.watchCard(for: question)
        #expect(!built.isSensitive)
        #expect(!built.canSend)
        #expect(built.canReply)
        #expect(built.canLater)

        let read = try JSONDecoder.wire.decode(ThreadRead.self, from: Data(#"{"items":[]}"#.utf8))
        #expect(WatchSnapshotBuilder.cards(in: read, readAt: t0, showsHiddenInLife: true) == nil)
        let shown = WatchSnapshotBuilder.cards(in: read, readAt: t0, showsHiddenInLife: false)
        #expect(shown?.waitingCount == 0)
        #expect(shown?.cards.isEmpty == true)
    }
}
