import Foundation
import Testing
import Wire
@testable import LifeWire

struct HiddenInLifeWireTests {
    @Test func chatMarksDefaultsHiddenInLifeToFalseAndDecodesTrueIndependently() throws {
        let older = try JSONDecoder.wire.decode(
            ChatMarks.self, from: Data(#"{"archived":true,"markedUnread":true,"pinned":2}"#.utf8))
        #expect(older.hiddenInLife == false)
        #expect(older.archived == true)
        #expect(older.markedUnread == true)
        #expect(older.pinned == 2)

        let hidden = try JSONDecoder.wire.decode(
            ChatMarks.self, from: Data(#"{"archived":false,"markedUnread":false,"hiddenInLife":true}"#.utf8))
        #expect(hidden.hiddenInLife == true)
        #expect(hidden.archived == false)
        #expect(hidden.markedUnread == false)
    }

    @Test func chatMarksChangeEncodesPersonChatAndMatterScopesWithOptionalHiddenInLife() throws {
        func encoded(_ change: ChatMarksChange) throws -> [String: Any] {
            let data = try JSONEncoder().encode(change)
            return try #require(JSONSerialization.jsonObject(with: data) as? [String: Any])
        }

        let person = try encoded(ChatMarksChange(.person("person:alder"), hiddenInLife: true))
        #expect(person["person"] as? String == "person:alder")
        #expect(person["hiddenInLife"] as? Bool == true)

        let chat = try encoded(
            ChatMarksChange(.chats([ChatMarksChange.Chat(ChatRef(source: "whatsapp", key: "g1"))]), hiddenInLife: false)
        )
        #expect(chat["hiddenInLife"] as? Bool == false)
        #expect((chat["chats"] as? [[String: Any]])?.count == 1)

        let matter = try encoded(ChatMarksChange(.matter("matter_alpha"), hiddenInLife: true))
        #expect(matter["matter"] as? String == "matter_alpha")
        #expect(matter["hiddenInLife"] as? Bool == true)

        let untouched = try encoded(ChatMarksChange(.person("person:alder"), notify: .set(.quiet)))
        #expect(untouched["hiddenInLife"] == nil)
    }

    @Test func settingsViewDecodesHiddenInLifeAndToleratesOlderHostsWithoutIt() throws {
        let older = try JSONDecoder.wire.decode(
            SettingsView.self, from: Data(#"{"sections":[],"settings":[]}"#.utf8))
        #expect(older.hiddenInLife == nil)

        let json = """
            {
              "sections": [],
              "settings": [],
              "hiddenInLife": {
                "people": [{ "ref": "person:birch", "name": "Birch", "waitingCount": 2 }],
                "chats": [{ "ref": "chat:whatsapp|group_1", "name": "Neighbors", "source": "whatsapp", "isGroup": true, "waitingCount": 0 }],
                "matters": [{ "id": "matter_42", "name": "Lease renewal", "waitingCount": 1 }],
                "affectedMatters": ["matter_linked_to_birch"]
              }
            }
            """
        let decoded = try JSONDecoder.wire.decode(SettingsView.self, from: Data(json.utf8))
        let hidden = try #require(decoded.hiddenInLife)
        #expect(!hidden.isEmpty)
        #expect(hidden.personRefs == ["person:birch"])
        #expect(hidden.chatRefs == ["chat:whatsapp|group_1"])
        #expect(hidden.matterIDs == ["matter_42"])
        #expect(hidden.affectedMatters == ["matter_linked_to_birch"])
        #expect(hidden.allHiddenMatterIDs == ["matter_42", "matter_linked_to_birch"])
        #expect(hidden.people.first?.waitingCount == 2)
        #expect(hidden.chats.first?.source == "whatsapp")
        #expect(hidden.matters.first?.waitingCount == 1)

        // Older hosts omitting `affectedMatters` decode it as empty.
        let withoutAffected = try JSONDecoder.wire.decode(
            SettingsView.self,
            from: Data(
                #"{"sections":[],"settings":[],"hiddenInLife":{"people":[],"chats":[],"matters":[{"id":"matter_1","name":"M","waitingCount":0}]}}"#
                    .utf8))
        #expect(withoutAffected.hiddenInLife?.affectedMatters == [])
        #expect(withoutAffected.hiddenInLife?.allHiddenMatterIDs == ["matter_1"])
    }

    @Test func affectedMattersHideCardsAgentWorkAndNotifications() throws {
        let hidden = SettingsView.HiddenInLife(
            people: [.init(ref: "person:birch", name: "Birch")],
            chats: [.init(ref: "chat:whatsapp|g1", name: "Neighbors", source: "whatsapp", isGroup: true)],
            matters: [.init(id: "matter_explicit", name: "Explicit")],
            affectedMatters: ["matter_linked"]
        )

        func makeCard(ref: String, pushId: String? = nil, matterId: String? = nil, ridesMatter: String? = nil) throws
            -> RequestForOwner
        {
            var dict: [String: Any] = [
                "ref": ref,
                "cardVersion": "v1",
                "group": "agent question",
                "title": "Check \(ref)",
                "question": "Proceed?",
                "asker": "Agent",
                "options": [],
                "clips": [],
                "likelyPeople": [],
                "links": [],
            ]
            if let pushId { dict["pushId"] = pushId }
            if let matterId { dict["matter"] = ["id": matterId, "name": "M"] }
            if let ridesMatter {
                dict["ridesOn"] = ["observations": 0, "matters": 1, "pages": 0, "matterIds": [ridesMatter]]
            }
            let data = try JSONSerialization.data(withJSONObject: dict)
            return try JSONDecoder.wire.decode(RequestForOwner.self, from: data)
        }

        let explicitCard = try makeCard(ref: "dec_explicit", matterId: "matter_explicit")
        let linkedCard = try makeCard(ref: "dec_linked", pushId: "push_linked", matterId: "matter_linked")
        let ridesLinkedCard = try makeCard(ref: "dec_rides", ridesMatter: "matter_linked")
        let publicCard = try makeCard(ref: "dec_public", pushId: "push_public", matterId: "matter_public")

        #expect(hidden.hides(card: explicitCard))
        #expect(hidden.hides(card: linkedCard))
        #expect(hidden.hides(card: ridesLinkedCard))
        #expect(!hidden.hides(card: publicCard))

        let work = AgentWorkNow(
            running: [
                AgentWork(turn: 1, title: "Explicit", since: Date(timeIntervalSince1970: 0), matter: "matter_explicit"),
                AgentWork(turn: 2, title: "Linked", since: Date(timeIntervalSince1970: 0), matter: "matter_linked"),
                AgentWork(turn: 3, title: "Public", since: Date(timeIntervalSince1970: 0), matter: "matter_public"),
                AgentWork(turn: 4, title: "General", since: Date(timeIntervalSince1970: 0), matter: nil),
            ],
            finished: []
        )
        #expect(hidden.visibleRunningWork(in: work).map(\.title) == ["Public", "General"])

        // Delivered draft-ready notification carrying only pushId matches via pre-refresh card snapshot.
        let draftPushInfo: [AnyHashable: Any] = ["pushId": "push_linked"]
        let draftRoute = NotificationRoute(userInfo: draftPushInfo)
        #expect(
            hidden.hidesNotification(
                route: draftRoute,
                userInfo: draftPushInfo,
                cardsByPushId: ["push_linked": linkedCard]))
        #expect(
            !hidden.hidesNotification(
                route: NotificationRoute(userInfo: ["pushId": "push_public"]),
                userInfo: ["pushId": "push_public"],
                cardsByPushId: ["push_public": publicCard]))

        // Fallback `.including(target)` matches even when settings refresh failed after hide.
        let stale = SettingsView.HiddenInLife()
        let fallback = stale.including(.matter(id: "matter_linked", name: "Linked"))
        #expect(
            !stale.hidesNotification(
                route: draftRoute, userInfo: draftPushInfo, cardsByPushId: ["push_linked": linkedCard]))
        #expect(
            fallback.hidesNotification(
                route: draftRoute, userInfo: draftPushInfo, cardsByPushId: ["push_linked": linkedCard]))

        // Thread notification linked via handed matter or cited ref matches `affectedMatters`.
        let threadInfo: [AnyHashable: Any] = ["kind": "thread.answered", ThreadNotification.entryIdKey: 42]
        let threadRoute = NotificationRoute(userInfo: threadInfo)
        #expect(
            hidden.hidesNotification(
                route: threadRoute,
                userInfo: threadInfo,
                entriesById: [42: .init(handedMatters: ["matter_linked"])]))
        #expect(
            hidden.hidesNotification(
                route: threadRoute,
                userInfo: threadInfo,
                entriesById: [42: .init(refs: ["person:birch"])]))
    }

    @Test func chatRowHiddenInLifeActionAlignsReadStateAndToggleTarget() throws {
        func makeRow(ref: String?, person: String?, hiddenMark: Bool = false) throws -> ChatRow {
            var dict: [String: Any] = [
                "source": "whatsapp",
                "name": "Birch",
                "isGroup": ref != nil && person == nil,
                "members": 2,
                "last": [
                    "id": "msg:whatsapp|m1",
                    "at": "2026-12-24T10:00:00Z",
                    "fromMe": false,
                    "kind": "text",
                    "preview": "hi",
                    "deleted": false,
                ],
                "signals": ["readReceipts": false],
                "takes": ["readReceipts": false],
                "marks": [
                    "archived": false,
                    "markedUnread": false,
                    "hiddenInLife": hiddenMark,
                ],
                "network": [:],
                "unread": 0,
                "unreadFrom": "network",
            ]
            if let ref { dict["ref"] = ref }
            if let person { dict["person"] = person }
            let data = try JSONSerialization.data(withJSONObject: dict)
            return try JSONDecoder.wire.decode(ChatRow.self, from: data)
        }

        let chatRef = try #require(ChatRef("chat:whatsapp|c1"))
        let singleRow = try makeRow(ref: chatRef.description, person: "person:birch", hiddenMark: false)
        let chatMarkedRow = try makeRow(ref: chatRef.description, person: "person:birch", hiddenMark: true)
        let mergedRow = try makeRow(ref: nil, person: "person:birch", hiddenMark: false)
        let groupRow = try makeRow(ref: chatRef.description, person: nil, hiddenMark: false)
        let meMergedRow = try makeRow(ref: nil, person: "person:me", hiddenMark: false)

        let emptyHidden = SettingsView.HiddenInLife()
        let personHidden = SettingsView.HiddenInLife(people: [.init(ref: "person:birch", name: "Birch")])
        let chatHidden = SettingsView.HiddenInLife(
            chats: [.init(ref: chatRef.description, name: "Birch", source: "whatsapp")])

        // Single-chat unhidden row toggles the chat itself (matching marks.hiddenInLife & row.target).
        #expect(
            singleRow.hiddenInLifeAction(marks: singleRow.marks, hidden: emptyHidden)
                == ChatRowHiddenAction(target: .chat(ref: chatRef, name: "Birch"), isHidden: false))

        // Single-chat row hidden ONLY by chat mark shows "Show in Life" targeting the chat (never person).
        #expect(
            chatMarkedRow.hiddenInLifeAction(marks: chatMarkedRow.marks, hidden: chatHidden)
                == ChatRowHiddenAction(target: .chat(ref: chatRef, name: "Birch"), isHidden: true))

        // A filtered list can retain the old mark after Show. Use it only until settings arrive.
        #expect(chatMarkedRow.hiddenInLifeAction(marks: chatMarkedRow.marks, hidden: nil)?.isHidden == true)
        #expect(chatMarkedRow.hiddenInLifeAction(marks: chatMarkedRow.marks, hidden: emptyHidden)?.isHidden == false)
        #expect(
            chatMarkedRow.hiddenInLifeAction(marks: chatMarkedRow.marks, hidden: personHidden)
                == ChatRowHiddenAction(target: .person(ref: "person:birch", name: "Birch"), isHidden: true))

        // Single-chat row hidden ONLY by person shows "Show in Life" targeting the person (never re-hiding).
        #expect(
            singleRow.hiddenInLifeAction(marks: singleRow.marks, hidden: personHidden)
                == ChatRowHiddenAction(target: .person(ref: "person:birch", name: "Birch"), isHidden: true))

        // Merged person row reads person hidden state and toggles person (even when chat-only mark is false).
        #expect(
            mergedRow.hiddenInLifeAction(marks: mergedRow.marks, hidden: emptyHidden)
                == ChatRowHiddenAction(target: .person(ref: "person:birch", name: "Birch"), isHidden: false))
        #expect(
            mergedRow.hiddenInLifeAction(marks: mergedRow.marks, hidden: personHidden)
                == ChatRowHiddenAction(target: .person(ref: "person:birch", name: "Birch"), isHidden: true))

        // Group chat row toggles chat; merged self row offers no hide action.
        #expect(
            groupRow.hiddenInLifeAction(marks: groupRow.marks, hidden: emptyHidden)
                == ChatRowHiddenAction(target: .chat(ref: chatRef, name: "Birch"), isHidden: false))
        #expect(meMergedRow.hiddenInLifeAction(marks: meMergedRow.marks, hidden: emptyHidden) == nil)
    }

    @Test func hidesCardMatchesLikelyPeopleSuggestedPeopleAndVoiceGuesses() throws {
        let hidden = SettingsView.HiddenInLife(
            people: [.init(ref: "person:birch", name: "Birch")]
        )
        let birch: [String: Any] = ["ref": "person:birch", "name": "Birch", "kind": "person"]
        let cedar: [String: Any] = ["ref": "person:cedar", "name": "Cedar", "kind": "person"]

        func decodeCard(_ extra: [String: Any]) throws -> RequestForOwner {
            var dict: [String: Any] = [
                "ref": "dec_who",
                "cardVersion": "v1",
                "group": "name",
                "title": "Who is this?",
                "question": "Who is this?",
                "asker": "Life",
                "options": [],
                "clips": [],
                "likelyPeople": [],
                "links": [],
            ]
            for (k, v) in extra { dict[k] = v }
            return try JSONDecoder.wire.decode(
                RequestForOwner.self, from: try JSONSerialization.data(withJSONObject: dict))
        }

        let likelyHidden = try decodeCard(["likelyPeople": [birch]])
        let suggestedHidden = try decodeCard(["suggestedPeople": [cedar, birch]])
        let voiceGuessHidden = try decodeCard([
            "group": "voice",
            "voiceGuesses": [["person": birch, "why": "Matched recent conversation"]],
        ])
        let publicOnly = try decodeCard([
            "likelyPeople": [cedar],
            "suggestedPeople": [cedar],
            "voiceGuesses": [["person": cedar, "why": "Other speaker"]],
        ])

        #expect(hidden.hides(card: likelyHidden))
        #expect(hidden.hides(card: suggestedHidden))
        #expect(hidden.hides(card: voiceGuessHidden))
        #expect(!hidden.hides(card: publicOnly))
    }

    @Test func canonicalSettingsOverridesStaleLoadedChatAndPersonFlagsAfterUnhide() throws {
        let chatRef = try #require(ChatRef("chat:whatsapp|c1"))
        let staleLoadedChat = try JSONDecoder.wire.decode(
            ChatPageChat.self,
            from: Data(
                """
                {
                  "ref": "chat:whatsapp|c1",
                  "person": "person:birch",
                  "name": "Birch",
                  "isGroup": false,
                  "members": 2,
                  "networkReach": { "state": "ready" },
                  "signals": { "readReceipts": false, "typing": false },
                  "marks": { "archived": false, "markedUnread": false, "hiddenInLife": true },
                  "personNotify": { "person": "person:birch", "notify": null, "hiddenInLife": true }
                }
                """.utf8))

        // Before canonical settings load (`nil`), fall back to the loaded chat/person flags.
        #expect(
            SettingsView.HiddenInLife.isChatHidden(nil, ref: chatRef, loadedMark: staleLoadedChat.marks.hiddenInLife))
        #expect(
            SettingsView.HiddenInLife.isPersonHidden(
                nil, ref: "person:birch", loadedMark: staleLoadedChat.personNotify?.hiddenInLife == true))
        #expect(
            SettingsView.HiddenInLife.isChatTargetHidden(
                nil, target: .chat(chatRef), loadedChat: staleLoadedChat))

        // After unhiding both chat and person, canonical settings overrides stale loaded flags (even when another item
        // remains hidden so `hiddenInLife` is non-empty).
        let unhiddenCanonical = SettingsView.HiddenInLife(
            matters: [.init(id: "matter_other", name: "Other")]
        )
        #expect(
            !SettingsView.HiddenInLife.isChatHidden(
                unhiddenCanonical, ref: chatRef, loadedMark: staleLoadedChat.marks.hiddenInLife))
        #expect(
            !SettingsView.HiddenInLife.isPersonHidden(
                unhiddenCanonical, ref: "person:birch", loadedMark: staleLoadedChat.personNotify?.hiddenInLife == true))
        #expect(
            !SettingsView.HiddenInLife.isChatTargetHidden(
                unhiddenCanonical, target: .chat(chatRef), loadedChat: staleLoadedChat))

        // When the person is still hidden in canonical settings, loaded chat metadata still identifies that person.
        let personStillHidden = SettingsView.HiddenInLife(
            people: [.init(ref: "person:birch", name: "Birch")]
        )
        #expect(
            !SettingsView.HiddenInLife.isChatHidden(
                personStillHidden, ref: chatRef, loadedMark: staleLoadedChat.marks.hiddenInLife))
        #expect(
            SettingsView.HiddenInLife.isPersonHidden(
                personStillHidden, ref: "person:birch", loadedMark: false))
        #expect(
            SettingsView.HiddenInLife.isChatTargetHidden(
                personStillHidden, target: .chat(chatRef), loadedChat: staleLoadedChat))
    }

    @Test func hiddenChatAndPersonHideChatMessageNotifications() {
        let hidden = SettingsView.HiddenInLife(
            people: [.init(ref: "person:birch", name: "Birch")],
            chats: [.init(ref: "chat:whatsapp|hidden", name: "Secret", source: "whatsapp")]
        )
        let byChatRoute = NotificationRoute.chatMessage(
            pushId: "0123456789abcdef", chatRef: "chat:whatsapp|hidden", life: nil, client: nil)
        #expect(
            hidden.hidesNotification(
                route: byChatRoute, userInfo: [ChatMessageNotification.chatRefKey: "chat:whatsapp|hidden"]))

        let personPayloadJSON = #"""
            {
              "pushId": "fedcba9876543210",
              "chatRef": "chat:whatsapp|direct",
              "source": "whatsapp",
              "networkLabel": "WhatsApp",
              "name": "Birch",
              "person": "person:birch",
              "isGroup": false,
              "unreadNewCount": 1,
              "canSend": true,
              "isAlreadyRead": false,
              "messages": []
            }
            """#
        let byPersonRoute = NotificationRoute.chatMessage(
            pushId: "fedcba9876543210", chatRef: "chat:whatsapp|direct", life: nil, client: nil)
        #expect(
            hidden.hidesNotification(
                route: byPersonRoute,
                userInfo: [ChatMessageNotification.userInfoKey: personPayloadJSON]))

        let visibleRoute = NotificationRoute.chatMessage(
            pushId: "aaaaaaaaaaaaaaaa", chatRef: "chat:whatsapp|public", life: nil, client: nil)
        #expect(
            !hidden.hidesNotification(
                route: visibleRoute, userInfo: [ChatMessageNotification.chatRefKey: "chat:whatsapp|public"]))
    }
}
