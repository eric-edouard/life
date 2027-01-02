import Foundation
import LifeWire

/// Messaging chats, pages, marks, files, translation, search and bridge management endpoints.
public protocol LifeMessagingAPI: Sendable {
    /// Compact rich notification context for one chat, by opaque `pushId` or `chat` ref (`read_chat_notification`).
    func readChatNotification(
        pushId: String?, chat: String?, for target: PairingTarget, timeout: TimeInterval?
    ) async throws -> String
    /// Searches his chat messages (`search_chat_messages`) with hidden chats/people/messages already filtered.
    func searchChatMessages(q: String, limit: Int?) async throws -> ChatMessageSearchReply
    /// A chat file's bytes in one form (`GET /chat-files/<token>?form=`), from the Life paired now.
    func readChatFile(token: String, form: ChatFileForm) async throws -> Data
    func clearChatFileCache()
    /// His chats as Messaging lists them (`read_chat_list`), as `ChatList`: archived ones or the others, one row per person
    /// (`merged`), only these networks (`sources`, nil: all), only what one chat filter keeps out
    /// (`filter`, its id), before `earlier`; `ifNot` the version held.
    func readChatList(
        archived: Bool, before: String?, filter: String?, ifNot: String?, merged: Bool, sources: [String]?,
        includeHidden: Bool
    ) async throws -> VersionedReadResponse<ChatList>
    /// One chat page (`read_messaging_chat_page`), as `ChatPage`: the newest, or before or after a cursor, or around a message.
    func readMessagingChatPage(
        _ target: ChatPageTarget?, before: String?, after: String?, around: MessageRef?, limit: Int?,
        includeHidden: Bool
    )
        async throws -> ChatPage
    /// Every version of an edited message (`read_message_versions`), as `MessageVersions`.
    func readMessageVersions(message: MessageRef) async throws -> VersionedReadResponse<MessageVersions>
    /// His Life-only marks changed (`change_local_chat_state`), as `ChatMarksResult`.
    func changeLocalChatState(_ change: ChatMarksChange) async throws -> String
    /// Set one messaging signal by network with `change_setting` and return `ChatSignalsResult`.
    func changeSetting(_ signal: ChatSignal, sources: [String: Bool]) async throws -> String
    /// Poll chat changes from cursor or now. Allow 15 seconds beyond the requested wait.
    func pollChatChanges(cursor: String?, wait: Duration) async throws -> ChatChangedPoll
    /// Perform one chat action without message content (`act_in_chat`).
    func actInChat(_ act: ChatAct) async throws -> String
    /// Restart or advance one messaging bridge sign-in step from this phone (`reconnect_messaging_network`).
    func reconnectMessagingNetwork(_ request: NetworkReconnectRequest) async throws -> NetworkReconnectReply
    func removeMessagingNetwork(_ request: NetworkRemoveRequest) async throws -> NetworkRemoveReply
    /// A chat voice note's words with their times (`read_voice_note_transcript`), as `VoiceNoteWords`.
    func readVoiceNoteTranscript(message: MessageRef) async throws -> VoiceNoteWords
    /// His `text` in `into` (BCP 47) as he writes in `chat` (`adapt_message_to_chat_language`, his provider), with what it says back.
    func adaptMessageToChatLanguage(_ text: String, into: String, chat: ChatRef) async throws -> TranslatedText
    /// Submit the owner's message to the chosen pairing and return its reference and version.
    func submitOwnerComposedMessage(_ card: OwnerComposedMessage, for target: PairingTarget) async throws
        -> OwnerMessageSubmission
}
