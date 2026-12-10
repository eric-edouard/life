import LifeWire
import Foundation
import Wire

/// Life's connector, typed: the one place tool names appear. Each gives the tool's JSON text, which `JSONDecoder.wire` reads into
/// the models and `ReadCache` keeps as it came. An action gives its progress messages to `onProgress` and takes the key of his tap.
/// The versioned reads (`VersionedRead`) take `ifNot`, the version held: Life then answers only `{version, unchanged:
/// true}` while nothing changed.
public protocol LifeAPI: Sendable {
    /// The card a push names, from `target` (nil: the Life paired now).
    func readInbox(pushId: String, for target: PairingTarget) async throws -> String
    /// A page of his thread, newest 3 days first (`before`: the page `earlier` named); `ifNot` the version held.
    func readDesignCatalog(ifNot: String?) async throws -> ReadReply<DesignCatalog>
    func readThread(before: String?, ifNot: String?) async throws -> ReadReply<ThreadRead>
    /// What a `life:` link names, opened by its ref from `target` (nil: the Life paired now).
    func fetch(_ ref: String, for target: PairingTarget) async throws -> String
    /// The pictures these ids name (a party's `picture.id`), at most 64 (`PictureCache`).
    func readPersonPictures(_ ids: [String]) async throws -> PersonPictures
    /// A matter in full (`read_matter`), as `Matter`: its page, from `target` (nil: the Life paired now).
    func readMatter(_ id: String, for target: PairingTarget) async throws -> String
    /// His directory: everyone with a page, as `PeopleList` (`read_people_and_organizations` with no name).
    func readPeople(ifNot: String?) async throws -> ReadReply<PeopleList>
    /// What he can turn on and where each stands (`read_integrations`), for the onboarding.
    func readIntegrations() async throws -> ReadReply<IntegrationList>
    /// His settings (`read_settings`), as `SettingsView`.
    func readSettings(ifNot: String?) async throws -> ReadReply<SettingsView>
    /// His tap on a setting (`change_setting`): each as it now stands.
    func changeSetting(_ request: SettingChangeRequest) async throws -> String
    /// His instructions (`read_instructions`), with the lines replaced or ended when `history`.
    func readInstructions(history: Bool, ifNot: String?) async throws -> ReadReply<InstructionsView>
    /// His instruction from the screen (`record_instruction`, `via` `tap`).
    func recordInstruction(_ request: InstructionRequest) async throws -> String
    /// His Delete of an instruction (`delete_from_memory` on its id): a preview, then the write on its `confirm`.
    func deleteInstruction(_ id: String, said: String) async throws -> String
    /// His tap on a Mac step: it opens on his Mac (`open_mac_step`).
    func openMacStep(_ step: String) async throws -> String
    /// His revoke of a paired app, after "Are you sure?" (`revoke_paired_app`).
    func revokePairedApp(_ client: String, confirmed: Bool) async throws -> String
    /// A thread basic set, or the last change undone (`change_design`).
    func changeDesign(_ change: DesignChange) async throws -> String
    /// One change of his own entry, his goals or what Life may keep (`change_directory_entry`).
    func changeDirectoryEntry(_ change: DirectoryEntryChange) async throws -> String
    func readRegisteredAgents(ifNot: String?) async throws -> ReadReply<RegisteredAgents>
    func changeRegisteredAgent(_ change: AgentSettingChange) async throws -> String

    /// His answer, to the Life it was decided for (`target`) and no other.
    func answerDecision(
        _ answer: AnswerRequest, answerKey: String, for target: PairingTarget,
        onProgress: @escaping @Sendable (Data) -> Void
    ) async throws -> String
    /// An appointment Life added to his calendar, by its push's `pushId` or its own id (one of the two), from `target`
    /// (nil: the one paired now).
    func readAppointment(_ key: AppointmentKey, for target: PairingTarget) async throws -> String
    /// His Remove (`isOn` false) or Undo (`isOn` true) of one, from `target`.
    func changeAppointment(_ appointment: String, isOn: Bool, for target: PairingTarget) async throws -> String
    /// Who moves next on matter `id` (`correct_memory` `matter-holder`): he (`isHis`, his "I'm handling it") or Life
    /// (his hand-back), bound to `target`.
    func holdMatter(_ id: String, isHis: Bool, for target: PairingTarget) async throws -> String
    /// His word that matter `id` is done, or dropped (`isDropped`: it won't be done): every open step ends
    /// (`correct_memory` `outdated` with `matter`), bound to `target`.
    func closeMatter(_ id: String, isDropped: Bool, for target: PairingTarget) async throws -> String
    /// Ask Life (`ask_main_session`): his words, his Stop, his reaction or his presence. The lines of an ask stream to
    /// `onProgress`; the call ends on its answer.
    func askMainSession(
        _ request: MainSessionRequest, answerKey: String?, onProgress: @escaping @Sendable (Data) -> Void
    ) async throws -> String
    /// A photo's or file's bytes kept on Life's Mac for his next ask (`POST /files`), bound to `target`:
    /// Life's id for them.
    func uploadFile(_ data: Data, type: String, for target: PairingTarget) async throws -> String
    /// The bytes of a file an entry of his thread shows (`GET /files/<id>`), bound to `target`.
    func readFile(_ id: String, for target: PairingTarget) async throws -> Data
    /// The bytes of the `index`th file of card `card`'s draft (`GET /files/<card>/<index>`), bound to `target`.
    func readCardFile(_ card: String, index: Int, for target: PairingTarget) async throws -> Data
    /// A chat file's bytes in one form (`GET /chat-files/<token>?form=`), from the Life paired now.
    func readChatFile(token: String, form: ChatFileForm) async throws -> Data
    func clearChatFileCache()

    /// His chats as Messaging lists them (`read_chat_list`), as `ChatList`: archived ones or the others, one row per person
    /// (`merged`), only these networks (`sources`, nil: all), before `earlier`; `ifNot` the version held.
    func readChatList(archived: Bool, before: String?, ifNot: String?, merged: Bool, sources: [String]?)
        async throws -> ReadReply<ChatList>
    /// One chat page (`read_chat_page`), as `ChatPage`: the newest, or before or after a cursor, or around a message.
    func readChatPage(_ target: ChatPageTarget, before: String?, after: String?, around: MessageRef?, limit: Int?)
        async throws -> ChatPage
    /// His messages matching `q` (`search_chat_messages`), as `ChatSearch`, before `earlier`, only these networks.
    func searchChatMessages(q: String, before: String?, sources: [String]?) async throws -> ChatSearch
    /// Every version of an edited message (`read_message_versions`), as `MessageVersions`.
    func readMessageVersions(message: MessageRef) async throws -> ReadReply<MessageVersions>
    /// His Life-only marks changed (`change_chat_marks`), as `ChatMarksResult`.
    func changeChatMarks(_ change: ChatMarksChange) async throws -> String
    /// One of his chat signals set for every network (`change_setting` of `messaging.<signal>`, by source), as
    /// `ChatSignalsResult`.
    func changeSetting(_ signal: ChatSignal, sources: [String: Bool]) async throws -> String
    /// The held poll of `chat.changed` past `cursor` (nil: from now), as `ChatChangedPoll`: answered on news or after
    /// `wait`, its read bounded by `wait` + 15 s.
    func pollChatChanges(cursor: String?, wait: Duration) async throws -> ChatChangedPoll
    /// His own message from a chat page asked as a typed card (`request_decision {typed}`), as `TypedCardAsked`.
    /// One of his content-free chat acts (`act_in_chat`), as `ChatActAnswer`.
    func actInChat(_ act: ChatAct) async throws -> String
    /// A chat voice note's words with their times (`read_voice_note_words`), as `VoiceNoteWords`.
    func readVoiceNoteWords(message: MessageRef) async throws -> VoiceNoteWords
    /// His `text` in `into` (BCP 47) as he writes in `chat` (`translate_text`, his provider), as `TranslatedText`.
    func translateText(_ text: String, into: String, chat: ChatRef) async throws -> TranslatedText
    /// Life's quick suggestions for `chat` (`read_quick_suggestions`), as `QuickSuggestions`.
    func readQuickSuggestions(chat: ChatRef) async throws -> QuickSuggestions
    /// A suggestion push's quick suggestions (`read_quick_suggestions {pushId}`), as `QuickSuggestions`, from `target`
    /// and no other.
    func readQuickSuggestions(pushId: String, for target: PairingTarget) async throws -> QuickSuggestions
    /// His typed card asked (`request_decision {typed}`), for `target`: `{ref, shown}`.
    func requestTypedCard(_ card: TypedCard, for target: PairingTarget) async throws -> TypedCardAsked
    /// This install's App Attest proof for its Mac's web address, or nil to ask what to prove (`POST /web-address/proof`),
    /// bound to `target`.
    func webAddressProof(_ proof: WebAddressProof.Proof?, for target: PairingTarget) async throws
        -> WebAddressProof.Answer
}

public struct MCPLifeAPI: LifeAPI {
    let client: MCPClient

    public init(client: MCPClient) {
        self.client = client
    }

    /// Only the card a push names (none once answered), with the inbox's counts: what a notification reads.
    public func readInbox(pushId: String, for target: PairingTarget) async throws -> String {
        try await readInbox(pushId: pushId, for: target, timeout: nil)
    }
    /// Notification-extension read of a push's card with a custom timeout budget (within iOS's ~28 s window).
    public func readInbox(
        pushId: String, for target: PairingTarget, timeout: TimeInterval?
    ) async throws -> String {
        try await client.call("read_inbox", ["pushId": pushId], for: target, timeout: timeout)
    }
    public func readDesignCatalog(ifNot: String?) async throws -> ReadReply<DesignCatalog> {
        try await ReadReply.decoded(
            try await client.call("read_design_catalog", ifNot.map { ["ifNot": $0] } ?? [:]),
            parse: DesignCatalog.parsed)
    }
    public func readThread(before: String?, ifNot: String?) async throws -> ReadReply<ThreadRead> {
        var arguments: [String: String] = [:]
        if let before { arguments["before"] = before }
        if let ifNot { arguments["ifNot"] = ifNot }
        return try await ReadReply.decoded(try await client.call("read_thread", arguments), parse: ThreadRead.parsed)
    }
    public func fetch(_ ref: String, for target: PairingTarget) async throws -> String {
        try await client.call("fetch", ["id": ref], for: target)
    }
    public func readPersonPictures(_ ids: [String]) async throws -> PersonPictures {
        try await decodeWire(try await client.call("read_person_pictures", ["ids": ids]), as: PersonPictures.self)
    }
    public func readMatter(_ id: String, for target: PairingTarget) async throws -> String {
        try await client.call("read_matter", ["id": id], for: target)
    }
    public func readPeople(ifNot: String?) async throws -> ReadReply<PeopleList> {
        try await ReadReply.decoded(
            try await readPages("read_people_and_organizations", field: "people", ifNot: ifNot),
            parse: PeopleList.parsed)
    }
    public func readIntegrations() async throws -> ReadReply<IntegrationList> {
        try await ReadReply.decoded(
            try await client.call("read_integrations", [String: String]()), parse: IntegrationList.parsed)
    }
    public func readSettings(ifNot: String?) async throws -> ReadReply<SettingsView> {
        try await ReadReply.decoded(
            try await client.call("read_settings", ReadPageRequest(ifNot: ifNot)), parse: SettingsView.parsed)
    }
    public func changeSetting(_ request: SettingChangeRequest) async throws -> String {
        try await client.call("change_setting", request)
    }
    public func readInstructions(history: Bool, ifNot: String?) async throws -> ReadReply<InstructionsView> {
        try await ReadReply.decoded(
            try await readPages("read_instructions", field: "history", ifNot: ifNot, history: history),
            parse: InstructionsView.parsed)
    }
    public func recordInstruction(_ request: InstructionRequest) async throws -> String {
        try await client.call("record_instruction", request)
    }
    public func deleteInstruction(_ id: String, said: String) async throws -> String {
        struct Deletion: Encodable, Sendable {
            let refs: [String]
            let said: String
            var confirm: String?
        }
        struct Preview: Decodable { let confirm: String }
        var deletion = Deletion(refs: [id], said: said)
        let preview = try await client.call("delete_from_memory", deletion)
        deletion.confirm = try JSONDecoder.json().decode(Preview.self, from: Data(preview.utf8)).confirm
        return try await client.call("delete_from_memory", deletion)
    }

    public func openMacStep(_ step: String) async throws -> String {
        try await client.call("open_mac_step", ["step": step])
    }
    public func revokePairedApp(_ client: String, confirmed: Bool) async throws -> String {
        struct Revoke: Encodable, Sendable {
            let client: String
            let confirmed: Bool
        }
        return try await self.client.call("revoke_paired_app", Revoke(client: client, confirmed: confirmed))
    }
    public func changeDesign(_ change: DesignChange) async throws -> String {
        try await client.call("change_design", ["change": change])
    }
    public func changeDirectoryEntry(_ change: DirectoryEntryChange) async throws -> String {
        try await client.call("change_directory_entry", change)
    }
    public func readRegisteredAgents(ifNot: String?) async throws -> ReadReply<RegisteredAgents> {
        try await ReadReply.decoded(
            try await readPages("read_registered_agents", field: "agents", ifNot: ifNot), parse: RegisteredAgents.parsed
        )
    }
    public func changeRegisteredAgent(_ change: AgentSettingChange) async throws -> String {
        try await client.call("change_registered_agent", change)
    }

    public func answerDecision(
        _ answer: AnswerRequest, answerKey: String, for target: PairingTarget,
        onProgress: @escaping @Sendable (Data) -> Void
    ) async throws -> String {
        try await client.call(
            "answer_decision", answer, answerKey: answerKey, for: target, onProgress: onProgress)
    }

    public func readAppointment(_ key: AppointmentKey, for target: PairingTarget) async throws -> String {
        try await readAppointment(key, for: target, timeout: nil)
    }

    public func readAppointment(
        _ key: AppointmentKey, for target: PairingTarget, timeout: TimeInterval?
    ) async throws -> String {
        let arguments =
            switch key {
            case .pushId(let id): ["pushId": id]
            case .appointment(let id): ["appointment": id]
            }
        return try await client.call("read_appointments", arguments, for: target, timeout: timeout)
    }

    public func changeAppointment(
        _ appointment: String, isOn: Bool, for target: PairingTarget
    ) async throws -> String {
        try await client.call(
            "change_appointment", ["action": isOn ? "restore" : "remove", "appointment": appointment],
            for: target)
    }

    public func holdMatter(
        _ id: String, isHis: Bool, for target: PairingTarget
    ) async throws -> String {
        let correction = ["kind": "matter-holder", "matter": id, "holder": isHis ? "owner" : "life"]
        return try await client.call(
            "correct_memory", MatterCorrection(correction: correction), for: target)
    }

    public func closeMatter(
        _ id: String, isDropped: Bool, for target: PairingTarget
    ) async throws -> String {
        var correction = ["kind": "outdated", "matter": id]
        if isDropped { correction["outcome"] = "dropped" }
        return try await client.call(
            "correct_memory", MatterCorrection(correction: correction), for: target)
    }

    public func askMainSession(
        _ request: MainSessionRequest, answerKey: String?, onProgress: @escaping @Sendable (Data) -> Void
    ) async throws -> String {
        // Even his presence takes the stream's 15 s idle limit: a cold session opens in about 8.
        try await client.call("ask_main_session", request, answerKey: answerKey, onProgress: onProgress)
    }

    public func uploadFile(_ data: Data, type: String, for target: PairingTarget) async throws -> String {
        try await client.uploadFile(data, type: type, for: target)
    }

    public func readFile(_ id: String, for target: PairingTarget) async throws -> Data {
        try await client.readFile(id, for: target)
    }

    public func readCardFile(_ card: String, index: Int, for target: PairingTarget) async throws -> Data {
        try await client.readCardFile(card, index: index, for: target)
    }

    public func clearChatFileCache() { client.clearChatFileCache() }

    /// Kept out of `LifeConnection`: a slow file is not a sleeping Mac.
    public func readChatFile(token: String, form: ChatFileForm) async throws -> Data {
        try await client.readChatFile(token, form: form)
    }

    public func readChatList(
        archived: Bool, before: String?, ifNot: String?, merged: Bool, sources: [String]?
    ) async throws -> ReadReply<ChatList> {
        return try await ReadReply.decoded(
            try await client.call(
                "read_chat_list",
                ChatListArguments(
                    archived: archived ? true : nil, before: before, ifNot: ifNot, merged: merged ? true : nil,
                    sources: sources)), parse: ChatList.parsed)
    }

    public func readChatPage(
        _ target: ChatPageTarget, before: String?, after: String?, around: MessageRef?, limit: Int?
    ) async throws -> ChatPage {
        var arguments = ChatPageArguments(before: before, after: after, around: around, limit: limit)
        switch target {
        case .chat(let chat): arguments.chat = chat
        case .person(let person): arguments.person = person
        }

        return try await decodeWire(try await client.call("read_chat_page", arguments), as: ChatPage.self)
    }

    public func searchChatMessages(q: String, before: String?, sources: [String]?) async throws -> ChatSearch {
        return try await decodeWire(
            try await client.call("search_chat_messages", ChatSearchArguments(q: q, before: before, sources: sources)),
            as: ChatSearch.self)
    }

    public func readMessageVersions(message: MessageRef) async throws -> ReadReply<MessageVersions> {
        return try await ReadReply.decoded(
            try await client.call("read_message_versions", ["message": message]), parse: MessageVersions.parsed)
    }

    public func changeChatMarks(_ change: ChatMarksChange) async throws -> String {
        try await client.call("change_chat_marks", change)
    }

    public func changeSetting(_ signal: ChatSignal, sources: [String: Bool]) async throws -> String {
        try await client.call("change_setting", SignalChange(changes: [.init(key: signal.settingKey, value: sources)]))
    }

    public func pollChatChanges(cursor: String?, wait: Duration) async throws -> ChatChangedPoll {
        return try await decodeWire(
            try await client.poll("chat.changed", cursor: cursor, wait: wait), as: ChatChangedPoll.self)
    }

    public func actInChat(_ act: ChatAct) async throws -> String {
        try await client.call("act_in_chat", act)
    }

    public func readVoiceNoteWords(message: MessageRef) async throws -> VoiceNoteWords {
        return try await decodeWire(
            try await client.call("read_voice_note_words", ["message": message]), as: VoiceNoteWords.self)
    }

    public func translateText(_ text: String, into: String, chat: ChatRef) async throws -> TranslatedText {
        return try await decodeWire(
            try await client.call("translate_text", ["chat": chat.description, "into": into, "text": text]),
            as: TranslatedText.self)
    }

    public func readQuickSuggestions(chat: ChatRef) async throws -> QuickSuggestions {
        return try await decodeWire(
            try await client.call("read_quick_suggestions", ["chat": chat]), as: QuickSuggestions.self)
    }

    public func webAddressProof(
        _ proof: WebAddressProof.Proof?, for target: PairingTarget
    ) async throws -> WebAddressProof.Answer {
        try await client.webAddressProof(proof, for: target)
    }

    public func readQuickSuggestions(pushId: String, for target: PairingTarget) async throws -> QuickSuggestions {
        return try await readQuickSuggestions(pushId: pushId, for: target, timeout: nil)
    }

    public func readQuickSuggestions(
        pushId: String, for target: PairingTarget, timeout: TimeInterval?
    ) async throws -> QuickSuggestions {
        return try await decodeWire(
            try await client.call("read_quick_suggestions", ["pushId": pushId], for: target, timeout: timeout),
            as: QuickSuggestions.self)
    }

    public func requestTypedCard(_ card: TypedCard, for target: PairingTarget) async throws -> TypedCardAsked {
        return try await decodeWire(
            try await client.call("request_decision", ["typed": card], for: target), as: TypedCardAsked.self)
    }
}

/// `read_chat_list`'s arguments, each absent while unset.
private struct ChatListArguments: Encodable {
    let archived: Bool?
    let before: String?
    let ifNot: String?
    let merged: Bool?
    let sources: [String]?
}

/// `read_chat_page`'s arguments: one of `chat` and `person`, at most one of `before`, `after` and `around`.
private struct ChatPageArguments: Encodable {
    var chat: ChatRef?
    var person: String?
    let before: String?
    let after: String?
    let around: MessageRef?
    let limit: Int?
}

/// `change_setting`'s arguments for one signal's whole value.
private struct SignalChange: Encodable {
    struct Change: Encodable {
        let key: String
        let value: [String: Bool]
    }

    let changes: [Change]
}

/// `search_chat_messages`' arguments.
private struct ChatSearchArguments: Encodable {
    let q: String
    let before: String?
    let sources: [String]?
}

/// `correct_memory`'s arguments for a correction on a whole matter.
private struct MatterCorrection: Encodable {
    let kind = "memory"
    let correction: [String: String]
}

/// `correct_memory`'s answer to a `matter-holder` word: the revision Life wrote, none when it changed nothing (his take
/// of a matter already his).
public struct MatterHolderAnswer: Decodable, Sendable {
    private struct Revision: Decodable {}
    private let done: [Revision]

    /// Whether the word moved the matter, from Life's answer `text`; unreadable, it did not.
    public static func isWritten(_ text: String) -> Bool {
        (try? JSONDecoder.json().decode(Self.self, from: Data(text.utf8)))?.done.isEmpty == false
    }
}

extension LifeAPI {
    public func clearChatFileCache() {}
}
