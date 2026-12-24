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
                "matters": [{ "id": "matter_42", "name": "Lease renewal", "waitingCount": 1 }]
              }
            }
            """
        let decoded = try JSONDecoder.wire.decode(SettingsView.self, from: Data(json.utf8))
        let hidden = try #require(decoded.hiddenInLife)
        #expect(!hidden.isEmpty)
        #expect(hidden.personRefs == ["person:birch"])
        #expect(hidden.chatRefs == ["chat:whatsapp|group_1"])
        #expect(hidden.matterIDs == ["matter_42"])
        #expect(hidden.people.first?.waitingCount == 2)
        #expect(hidden.chats.first?.source == "whatsapp")
        #expect(hidden.matters.first?.waitingCount == 1)
    }
}
