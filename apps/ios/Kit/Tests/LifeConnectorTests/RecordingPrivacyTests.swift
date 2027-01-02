import LifeSettingsMeta
import Foundation
import LifeNavigation
import LifeWire
import ServerAPI
import Testing

struct RecordingPrivacyTests {
    private func view(_ needs: String = "nothing", unavailable: Bool = false) throws -> SettingsView {
        try SettingsView.parsed(
            """
            {"sections":[],"myConversationsNeeds":"\(needs)","settings":[
            {"key":"voice.keptVoices","section":"pendant","label":"Voices","value":"everyone","isChanged":false},
            {"key":"voice.keptAudio","section":"pendant","label":"Audio","value":"audio_and_words","isChanged":false,"isUnavailable":\(unavailable)}]}
            """)
    }

    @Test func everythingKeptOnAnExistingPhone() async throws {
        let settings = try view()
        let current = try #require(settings.recordingPrivacy)
        #expect(!settings.offersRecordingPrivacy(inSetup: false, taughtVoice: true))
        #expect(!current.keepsLess(than: current))
        #expect(!current.myConversations)
        // An unpaired client throws on any attempted request.
        let waiting = try await ServerClient.unpaired.newVoices(for: current)
        #expect(waiting.isEmpty)
        for setting in settings.settings {
            #expect(!setting.isVisible(hasPendant: true))
            #expect(SettingsMap.place(of: setting.key, in: settings)?.path == [.area(.pendant), .recordingPrivacy])
        }
    }

    @Test func choiceAndPrerequisites() throws {
        let settings = try view()
        let old = try #require(settings.recordingPrivacy)
        #expect(settings.offersRecordingPrivacy(inSetup: true, taughtVoice: true))
        #expect(!settings.offersRecordingPrivacy(inSetup: true, taughtVoice: false))
        for needs in ["local_speech", "owner_voice"] {
            let blocked = try view(needs)
            #expect(!blocked.offersRecordingPrivacy(inSetup: true, taughtVoice: true))
        }
        let unknown = try view(unavailable: true)
        #expect(unknown.recordingPrivacy == nil)
        for choice in [
            RecordingPrivacy(myConversations: true, keepsAudio: true),
            RecordingPrivacy(myConversations: false, keepsAudio: false),
        ] {
            #expect(choice.keepsLess(than: old))
            #expect(!old.keepsLess(than: choice))
            #expect(choice.changes.map(\.key) == RecordingPrivacy.keys)
        }
    }

    @Test func waitingAndGone() async throws {
        let host = "new-voices.test"
        let url = try #require(URL(string: "https://new-voices.test"))
        let session = Stub.session(host: host) { seen in
            if seen.url.path == "/new-voices" {
                return .json(
                    """
                    {"voices":[{"id":"00000000-0000-4000-8000-000000000001","startedAt":"2026-03-01T10:00:00.000Z","endedAt":"2026-03-01T10:01:00.000Z","deletedAt":"2026-03-02T10:01:00.000Z","isUnheard":true}]}
                    """)
            }
            if seen.url.path.hasSuffix("000000000002/clip") { return Reply(status: 404) }
            if seen.url.path.hasSuffix("/clip") {
                #expect(seen.headers["Cache-Control"] == "no-store")
                return .json(#"{"audio":"YWJj","words":null}"#)
            }
            if seen.url.path.hasSuffix("/keep") {
                #expect(seen.method == "POST")
            } else {
                #expect(seen.method == "DELETE")
            }
            return Reply(status: 404)
        }
        let client = ServerClient(server: { url }, session: session, token: { "test" })
        let list = try await client.newVoices(for: .init(myConversations: true, keepsAudio: false))
        let entry = try #require(list.first)
        #expect(!entry.needsAttention(at: entry.deletedAt))
        #expect(entry.needsAttention(at: entry.deletedAt.addingTimeInterval(1)))
        let clip = try await client.newVoiceClip(entry.id)
        #expect(clip?.audio == Data("abc".utf8))
        #expect(clip?.words == nil)
        let gone = try #require(UUID(uuidString: "00000000-0000-4000-8000-000000000002"))
        let absent = try await client.newVoiceClip(gone)
        #expect(absent == nil)
        try await client.answerNewVoice(entry.id, keep: true)
        try await client.answerNewVoice(entry.id, keep: false)
    }
}
