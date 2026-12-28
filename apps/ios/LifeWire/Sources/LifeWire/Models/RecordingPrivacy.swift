/// The two independent parts of the pendant's recording choice. An unread choice has no defaults.
public struct RecordingPrivacy: Equatable, Sendable {
    public static let voices = "voice.keptVoices"
    public static let audio = "voice.keptAudio"
    public static let keys = [voices, audio]

    public var myConversations: Bool
    public var keepsAudio: Bool

    public init(myConversations: Bool, keepsAudio: Bool) {
        self.myConversations = myConversations
        self.keepsAudio = keepsAudio
    }

    public func keepsLess(than old: Self) -> Bool {
        (myConversations && !old.myConversations) || (!keepsAudio && old.keepsAudio)
    }

    public var changes: [SettingChangeRequest.Change] {
        [
            .init(key: Self.voices, value: .string(myConversations ? "my_conversations" : "everyone")),
            .init(key: Self.audio, value: .string(keepsAudio ? "audio_and_words" : "words")),
        ]
    }
}

extension SettingsView {
    public var recordingPrivacy: RecordingPrivacy? {
        guard let voices = setting(RecordingPrivacy.voices), !voices.isUnavailable,
            let audio = setting(RecordingPrivacy.audio), !audio.isUnavailable,
            [.string("everyone"), .string("my_conversations")].contains(voices.value),
            [.string("audio_and_words"), .string("words")].contains(audio.value)
        else { return nil }
        return RecordingPrivacy(
            myConversations: voices.value == .string("my_conversations"),
            keepsAudio: audio.value == .string("audio_and_words"))
    }

    public func offersRecordingPrivacy(inSetup: Bool, taughtVoice: Bool) -> Bool {
        inSetup && taughtVoice && myConversationsNeeds == "nothing"
            && recordingPrivacy == RecordingPrivacy(myConversations: false, keepsAudio: true)
    }
}
