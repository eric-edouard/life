import LifeWire
import Foundation
import Wire

/// Raw HTTP response returned by the paired computer for an allowlisted Mac overview request.
public struct OverviewHTTPResponse: Sendable {
    public let statusCode: Int
    public let contentType: String
    public let data: Data

    public init(statusCode: Int, contentType: String, data: Data) {
        self.statusCode = statusCode
        self.contentType = contentType
        self.data = data
    }
}

/// Connector operations and their wire names. Cache original JSON, decode with JSONDecoder.wire and pass ifNot on versioned reads.
public protocol LifeAPI: Sendable {
    /// The card a push names, from `target` (nil: the Life paired now).
    func readPendingOwnerRequests(pushId: String, for target: PairingTarget) async throws -> String
    func readDesignCatalog(ifNot: String?) async throws -> VersionedReadResponse<DesignCatalog>
    /// A page of his thread, newest 3 days first (`before` / `beforeId`: the page `earlier` / `nextEntries` named);
    /// `ifNot` the version held.
    func readLifeConversation(before: String?, beforeId: Int?, ifNot: String?, includeHidden: Bool) async throws
        -> VersionedReadResponse<ThreadRead>
    /// One exact thread exchange addressed by its opaque notification `pushId` (for notification previews & deep links).
    func readLifeConversation(pushId: String, for target: PairingTarget, timeout: TimeInterval?) async throws
        -> ThreadRead
    /// What a `life:` link names, opened by its ref from `target` (nil: the Life paired now).
    func fetch(_ ref: String, for target: PairingTarget) async throws -> String
    /// The pictures these ids name (a party's `picture.id`), at most 64 (`PictureCache`).
    func readPeopleAndOrganizationPictures(_ ids: [String]) async throws -> PersonPictures
    /// A notification's picture: from the Life its message was read with, and only while the words can wait for it.
    func readPeopleAndOrganizationPictures(
        _ ids: [String], for target: PairingTarget, timeout: TimeInterval
    ) async throws -> PersonPictures
    /// A matter in full (`read_matter`), as `Matter`: its page, from `target` (nil: the Life paired now).
    func readMatter(_ id: String, for target: PairingTarget) async throws -> String
    /// One project with its matters (`read_matters` of it).
    func readProject(_ id: String, for target: PairingTarget) async throws -> String
    /// His directory: everyone with a page, as `PeopleList` (`read_people_and_organizations` with no name).
    func readPeople(ifNot: String?, includeHidden: Bool) async throws -> VersionedReadResponse<PeopleList>
    /// What he can turn on and where each stands (`read_integrations`), for the onboarding.
    func readIntegrations() async throws -> VersionedReadResponse<IntegrationList>
    /// His computer's processor, memory and disk as they are loaded now (`read_system_resource_samples`, `computer`).
    func readComputerLoad() async throws -> VersionedReadResponse<ComputerLoad>
    /// Allowlisted Mac overview request (`GET /status/overview`, `activity`, `words`, `settings`, `screen`, and writes).
    func overviewRequest(
        method: String, path: String, query: [URLQueryItem], body: Data?, contentType: String?,
        timeout: TimeInterval, for target: PairingTarget
    ) async throws -> OverviewHTTPResponse
    /// What Life read on his computer's screen today, titles and times (`read_screen_words_today`): his token's alone.
    func readScreenWordsToday() async throws -> VersionedReadResponse<ScreenToday>
    /// Hey Life readiness counts and 30-day missed wake turns (`read_hey_life_readiness`), local and deterministic.
    func readHeyLifeReadiness() async throws -> HeyLifeReadiness
    /// The number of the last of a "Hey Life" ask's live lines that is still said to Life, nil when Life can't say
    /// (`read_hey_life_request_end`).
    func readHeyLifeRequestEnd(lines: [String]) async throws -> HeyLifeRequestEndReply
    /// His settings (`read_settings`), as `SettingsView`.
    func readSettings(ifNot: String?) async throws -> VersionedReadResponse<SettingsView>
    /// One setting read alone: what Life checks only when asked for it (`destinationAccess`) comes with it.
    func readSetting(_ key: String) async throws -> Setting?
    /// What Life asked or told him yesterday: `read_settings` gives it with its notifications section alone.
    func readYesterdayNotifications() async throws -> YesterdayNotifications?
    /// Structured tiered search for the owner's phone (`search_phone`: `fast` Life turns, `deep` pendant transcripts).
    func searchPhone(query: String, tier: PhoneSearchReply.Tier, limit: Int?) async throws -> PhoneSearchReply
    /// Searches his chat messages (`search_chat_messages`) with hidden chats/people/messages already filtered.
    func searchChatMessages(q: String, limit: Int?) async throws -> ChatMessageSearchReply
    /// The setup steps he said he doesn't need: a setting no list shows, read by its key.
    func readSkippedSetupSteps() async throws -> SettingValue
    /// The AI accounts with each one's plan usage: `read_settings` gives the usage with its AI section alone.
    func readAIAccounts() async throws -> AIAccountsOverview?
    /// `month` is `YYYY-MM`; nil: his current one.
    func readModelSpending(month: String?) async throws -> ModelSpending
    /// His tap on a setting (`change_setting`): each as it now stands.
    func changeSetting(_ request: SettingChangeRequest) async throws -> String
    /// His instructions (`read_instructions`), with the lines replaced or ended when `history`.
    func readInstructions(history: Bool, ifNot: String?) async throws -> VersionedReadResponse<InstructionsView>
    /// His instruction from the screen (`apply_owner_instruction`, `via` `tap`).
    func applyOwnerInstruction(_ request: InstructionRequest) async throws -> String
    /// His Delete of an instruction (`delete_from_memory` on its id): a preview, then the write on its `confirm`.
    func deleteInstruction(_ id: String, said: String) async throws -> String
    /// His Forget of what his computer's screen showed between two instants (`delete_from_memory`): a preview, then the
    /// write on its `confirm`. Nothing left there is done, not a failure: an answer that got lost had forgotten it.
    func forgetScreen(from: Date, to: Date, said: String) async throws
    /// His Remove of one saved line (`delete_from_memory` on its `msg:told-life|…`): with no `confirm`, or one of a set
    /// that has changed, what would go; with it, removed.
    func removeSavedLine(_ ref: String, said: String, confirm: String?) async throws -> SavedLineAnswer
    /// His tap on a Mac step: it opens on his Mac (`open_mac_setup_step`).
    func openMacSetupStep(_ step: String) async throws -> String
    /// His revoke of a paired app, after "Are you sure?" (`revoke_paired_app`).
    func revokePairedApp(_ client: String, confirmed: Bool) async throws -> String
    /// A fresh one-use pairing code for another app, from his phone alone (`mint_pairing_code`).
    func mintPairingCode() async throws -> MintedPairingCode
    /// The Lives connected to his, and what they asked each other (`read_connected_lives`); `peer`: one of them.
    func readConnectedLives(peer: String?) async throws -> VersionedReadResponse<ConnectedLives>
    /// His change of a connected Life, or a new one, from his phone alone (`manage_connected_life`).
    func manageConnectedLife(_ change: ConnectedLifeChange) async throws -> String
    /// His computer put to sleep, from his phone alone after his "Are you sure?" (`sleep_host`).
    func sleepHost() async throws -> String
    /// One saved reset used, or usage access allowed, on one AI account, from his phone alone after his "Are you sure?"
    /// (`change_ai_account`). Sent once; an answer lost on the way is `unsure`, never an error.
    func changeAIAccount(_ request: AIAccountChangeRequest) async throws -> AIAccountChanged
    /// A thread basic set, or the last change undone (`change_design`).
    func changeDesign(_ change: DesignChange) async throws -> String
    /// One change of his own entry, his goals or what Life may keep (`change_directory_entry`).
    func changeDirectoryEntry(_ change: DirectoryEntryChange) async throws -> String
    func readRegisteredAgents(ifNot: String?) async throws -> VersionedReadResponse<RegisteredAgents>
    /// What his workers are doing now, besides Ask Life (`read_agent_work`): the pill and its page.
    func readAgentWork(ifNot: String?, includeHidden: Bool) async throws -> VersionedReadResponse<AgentWorkNow>
    /// The next event of the calendar Life is given (`read_next_calendar_event`), for the Home Screen widget.
    func readNextCalendarEvent() async throws -> NextCalendarEvent
    func changeRegisteredAgent(_ change: AgentSettingChange) async throws -> String

    /// His answer, to the Life it was decided for (`target`) and no other.
    func answerRequestForOwner(
        _ answer: AnswerRequest, answerKey: String, for target: PairingTarget,
        onProgress: @escaping @Sendable (Data) -> Void
    ) async throws -> String
    /// His Remove (`isOn` false) or Undo (`isOn` true) of one, from `target`.
    func removeOrRestoreLifeAppointment(_ id: String, isOn: Bool, for target: PairingTarget) async throws -> String
    /// One appointment Life holds on `target`, by appointment id or push id (`read_life_calendar_appointment`).
    func readAppointment(_ key: AppointmentKey, for target: PairingTarget, timeout: TimeInterval?) async throws
        -> String
    /// Compact rich notification context for one chat, by opaque `pushId` or `chat` ref (`read_chat_notification`).
    func readChatNotification(
        pushId: String?, chat: String?, for target: PairingTarget, timeout: TimeInterval?
    ) async throws -> String
    /// Set the next actor on `target` to the owner when `isHis`, otherwise Life (`correct_memory`, `matter-holder`).
    func holdMatter(_ id: String, isHis: Bool, for target: PairingTarget) async throws -> String
    /// Mark the matter done or dropped on `target`, ending all open steps (`correct_memory`, `outdated`).
    func closeMatter(_ id: String, isDropped: Bool, for target: PairingTarget) async throws -> String
    /// `ask_life` streams progress until the answer, and also handles Stop, reactions and presence.
    func askLife(
        _ request: MainSessionRequest, answerKey: String?, onProgress: @escaping @Sendable (Data) -> Void
    ) async throws -> String
    /// His tap on a reminder, on `target`: whether it stands, and how the reminder does. Safe to repeat.
    func answerReminder(_ answer: ReminderAnswer, for target: PairingTarget) async throws -> ReminderAnswered
    /// What this phone is to ring by itself on `target`, or which rings it holds (`ask_life`'s `ringing`).
    func ringing(_ ringing: PhoneRinging, for target: PairingTarget) async throws -> PhoneRings
    /// His words for Life to remember (`save_owner_words_to_memory`), exactly as he confirmed them.
    func saveOwnerWordsToMemory(_ said: String) async throws -> String
    /// One to-do added to his list (`change_todo_item`): its JSON answer, `line` (what changed) and `result`.
    func addTodoItem(_ item: TodoItemAdded) async throws -> String
    /// Upload the file at `file` to `target` for the next ask, or for `chat`, which must take it (`POST /files`), and return
    /// its file ID; `sent` hears the bytes gone so far.
    func uploadFile(
        _ file: URL, type: String, chat: ChatRef?, for target: PairingTarget,
        sent: @escaping @Sendable (Int64) -> Void
    ) async throws -> String
    /// A file an entry of his thread shows (`GET /files/<id>`), bound to `target`: its caller's, to move or delete.
    func readFile(_ id: String, for target: PairingTarget) async throws -> URL
    /// A notification sound's audio (`GET /notification-sounds/<id>`), bound to `target`: its caller's, to move or delete.
    func readNotificationSound(_ id: String, for target: PairingTarget) async throws -> URL
    /// Fetches and verifies one private artifact preview over the paired channel (`GET /artifacts/<id>/revisions/<rev>/...`).
    func readArtifactPreview(_ ref: ArtifactRef, for target: PairingTarget) async throws -> ArtifactPreviewPayload
    /// The `index`th file of card `card`'s draft (`GET /files/<card>/<index>`), bound to `target`: its caller's, to move
    /// or delete; with `thumb`, a picture of it for a tile (`?form=thumb`: a photo as it is, a video's poster frame).
    func readCardFile(_ card: String, index: Int, thumb: Bool, for target: PairingTarget) async throws -> URL
    /// The `index`th review/proof file of card `card` (`GET /files/<card>/review/<index>`), bound to `target`.
    func readReviewFile(_ card: String, index: Int, thumb: Bool, for target: PairingTarget) async throws -> URL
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
    func estimateHistory(from: String) async throws -> HistoryEstimate
    /// A chat voice note's words with their times (`read_voice_note_transcript`), as `VoiceNoteWords`.
    func readVoiceNoteTranscript(message: MessageRef) async throws -> VoiceNoteWords
    /// His `text` in `into` (BCP 47) as he writes in `chat` (`adapt_message_to_chat_language`, his provider), with what it says back.
    func adaptMessageToChatLanguage(_ text: String, into: String, chat: ChatRef) async throws -> TranslatedText
    /// Submit the owner's message to the chosen pairing and return its reference and version.
    func submitOwnerComposedMessage(_ card: OwnerComposedMessage, for target: PairingTarget) async throws
        -> OwnerMessageSubmission
    /// This install's App Attest proof for its Mac's web address, or nil to ask what to prove (`POST /web-address/proof`),
    /// bound to `target`.
    func webAddressProof(_ proof: WebAddressProof.Proof?, for target: PairingTarget) async throws
        -> WebAddressProof.Answer
    /// His card's sign-in form (`POST /sign-in`): what the site showed.
    func signIn(_ form: SiteSignIn.Form, for target: PairingTarget) async throws -> SiteSignIn.Answer
    func isHostWindow(for target: PairingTarget) async throws -> Bool
    func changeEncryption(password: String?, deleteOriginal: Int64?, for target: PairingTarget) async throws
        -> EncryptionAnswer
    func runAsAdmin(_ form: AdminRun.Form, for target: PairingTarget) async throws -> AdminRun.Answer
    /// The one-use code a sign-in waits on (`POST /sign-in/code`): what the site showed.
    func enterSignInCode(_ code: SiteSignIn.Code, for target: PairingTarget) async throws -> SiteSignIn.Answer
    /// Owner-confirmed bound 1Password OTP for an active code challenge (`POST /sign-in/code/1password`).
    func enterOnePasswordCode(_ request: SiteSignIn.OnePasswordCodeRequest, for target: PairingTarget) async throws
        -> SiteSignIn.Answer
    /// One-attempt owner approval for a post-submit redirect or uncertain account handoff (`POST /sign-in/approve`).
    func approveSignIn(_ request: SiteSignIn.ApproveRequest, for target: PairingTarget) async throws
        -> SiteSignIn.Answer
    /// One look or action on an active browser turn (`POST /browser-turn`): its view, or what the step came to.
    func browserTurn(_ look: BrowserTurn.LookRequest, for target: PairingTarget) async throws -> BrowserTurn.Answer
    /// Saved logins matching an open sign-in card (`POST /sign-in/matches`).
    func signInMatches(_ request: SiteSignIn.MatchesRequest, for target: PairingTarget) async throws
        -> SiteSignIn.MatchesAnswer
    /// Sign in with one matched 1Password login (`POST /sign-in/1password`).
    func signInWithOnePassword(_ request: SiteSignIn.OnePasswordSignIn, for target: PairingTarget) async throws
        -> SiteSignIn.Answer
    /// Encrypted login and card copies for this pairing only.
    func readVaultItems(for target: PairingTarget) async throws -> CodeSaves?
    func replaceVaultItems(_ replace: CodeSaves.Replace, for target: PairingTarget) async throws
    func readCodeSaves(for target: PairingTarget) async throws -> CodeSaves?
    func changeCodeSaves(_ change: CodeSaves.Change, for target: PairingTarget) async throws
    /// Settings → Privacy → Saved logins 1Password status (`GET /vault/1password`).
    func readOnePasswordStatus() async throws -> VaultOnePassword.Status
    /// Connect a 1Password service account token (`POST /vault/1password/connect`).
    func connectOnePassword(_ connect: VaultOnePassword.Connect) async throws -> VaultOnePassword.Status
    /// Disconnect 1Password (`POST /vault/1password/disconnect`).
    func disconnectOnePassword() async throws -> VaultOnePassword.Status
    /// Explicitly opted-in retained browser sessions on his computer (`GET /sign-in/sessions`).
    func readRetainedSessions() async throws -> [SiteSignIn.RetainedSession]
    /// Signs out and deletes a retained browser session (`POST /sign-in/sessions/revoke`).
    func revokeRetainedSession(id: String) async throws -> SiteSignIn.RevokeSessionOutcome
    /// The computer's backup and the cloud folders it could go in (`GET /backup`), over the Mac link only.
    func readHostBackup() async throws -> HostBackup
    /// Starts it in one of them and answers its key, the same one until this phone says it has it (`POST /backup/start`).
    func startHostBackup(_ folder: String) async throws -> String
    /// This phone keeps the key: the computer clears it only if `keyId` matches the pending key (`POST /backup/key-saved`).
    func saidBackupKeyKept(keyId: String) async throws
    /// The computer's recovery key, until this phone says it has it: nil after, or when there is none (`POST /recovery-key`).
    func askForRecoveryKey() async throws -> String?
    /// The computer's AI and Google sign-ins this phone may finish (`GET /computer-sign-in`).
    func readComputerSignIn() async throws -> ComputerSignInOffer
    /// Starts one and answers its page (`POST /computer-sign-in/start`).
    func startComputerSignIn(_ body: [String: String]) async throws -> ComputerSignInStart
    /// Hands the computer where the page ended, and returns once it finished (`POST /computer-sign-in/finish`).
    func finishComputerSignIn(flow: String, callback: String) async throws
    /// He left the page (`POST /computer-sign-in/cancel`).
    func cancelComputerSignIn(flow: String) async throws
    /// The Google accounts the computer holds (`GET /google-accounts`), over the Mac link only.
    func readGoogleAccounts() async throws -> GoogleAccounts
    /// Forgets one account's sign-in there (`POST /google-accounts/remove`).
    func removeGoogleAccount(_ address: String) async throws
    /// The code that pairs a new phone (`POST /phone/new-phone-code`), over the Mac link only.
    func makeNewPhoneCode() async throws -> NewPhoneCode
    /// One real notification with fixed words, to prove they arrive: whether Apple took it (`POST /notifications-test`).
    func sendTestNotification() async throws -> Bool
    /// Turns a 1-tap plugin annotation action into an owner approval card (`POST /plugins/propose-action`).
    func proposePluginAction(
        pluginId: String, action: String, params: [String: PluginAnnotation.Action.ParamValue]?
    ) async throws -> PluginActionProposalResponse
    /// Resumes work after an expired or restart-cut runtime approval card (`POST /requests/:id/continue`).
    func continueRuntimeApproval(id: String) async throws
    /// One onboarding or pendant pairing step for Life's developer (`POST /reporting/phone`).
    func reportToDeveloper(_ report: PhoneReport.Submission) async throws
    func readActivityOffer() async throws -> ActivityOffer?
    func confirmActivity(_ code: ActivityConfirmation?) async throws
    /// A Live Activity push token (hex): push-to-start when `askId` is nil, else one ask's (`PUT /live-activity-token`).
    func setLiveActivityToken(_ hex: String, askId: UUID?) async throws
    /// Clears this phone's Live Activity push tokens (`DELETE /live-activity-token`).
    func clearLiveActivityTokens() async throws
    /// His computer's screen until it ends, told frame by frame (`GET /computer-screen`). A cancel ends it here; the
    /// computer hears of it from a batch that says `end`.
    func viewComputerScreen(_ hear: @escaping @Sendable (ComputerScreen.Heard) -> Void) async throws
    /// One small picture of it as it is now (`GET /computer-screen/still`), or why there is none.
    func readComputerStill() async throws -> ComputerScreen.Still
    /// Unlock from iPhone, on the Mac link only (`MCPClient+Unlock`): the key for one try, then the sealed password.
    func startUnlock() async throws -> UnlockStartAnswer
    func finishUnlock(sealed: Data) async throws -> UnlockFinishAnswer
    /// One batch of his hands on it (`POST /computer-screen/input`); `refused` once its view is over.
    func sendComputerScreenInput(_ batch: ComputerScreen.Batch) async throws
    /// Reads the computer's clipboard for the open view (`GET /computer-screen/clipboard`).
    func readComputerClipboard(view: String) async throws -> ComputerScreen.ClipboardContent
    /// Writes UTF-8 text (up to 64 KB) to the computer's clipboard (`POST /computer-screen/clipboard`).
    func writeComputerClipboard(_ write: ComputerScreen.ClipboardWrite) async throws
    /// Types his card into the shop's page there (`POST /computer-screen/card`): the parts the page then holds.
    func fillCard(_ write: ComputerScreen.CardWrite) async throws -> Set<ComputerScreen.CardPart.Kind>
}

extension LifeAPI {
    public func readLifeConversation(before: String?, beforeId: Int? = nil, ifNot: String?) async throws
        -> VersionedReadResponse<ThreadRead>
    {
        try await readLifeConversation(before: before, beforeId: beforeId, ifNot: ifNot, includeHidden: false)
    }

    public func readPeople(ifNot: String?) async throws -> VersionedReadResponse<PeopleList> {
        try await readPeople(ifNot: ifNot, includeHidden: false)
    }

    public func readAgentWork(ifNot: String?) async throws -> VersionedReadResponse<AgentWorkNow> {
        try await readAgentWork(ifNot: ifNot, includeHidden: false)
    }

    public func readProject(_: String, for _: PairingTarget) async throws -> String { throw MCPError.unreachable }

    public func overviewRequest(
        method _: String, path _: String, query _: [URLQueryItem], body _: Data?, contentType _: String?,
        timeout _: TimeInterval, for _: PairingTarget
    ) async throws -> OverviewHTTPResponse {
        OverviewHTTPResponse(statusCode: 404, contentType: "text/plain; charset=utf-8", data: Data("not found".utf8))
    }

    public func searchPhone(query: String, tier: PhoneSearchReply.Tier, limit: Int? = nil) async throws
        -> PhoneSearchReply
    {
        PhoneSearchReply(tier: tier, hits: [])
    }

    public func searchChatMessages(q: String, limit: Int? = nil) async throws -> ChatMessageSearchReply {
        ChatMessageSearchReply()
    }

    public func proposePluginAction(
        pluginId: String, action: String, params: [String: PluginAnnotation.Action.ParamValue]?
    ) async throws -> PluginActionProposalResponse {
        throw MCPError.refused("Plugin actions are unavailable")
    }

    public func continueRuntimeApproval(id: String) async throws {
        throw MCPError.refused("Continue task is unavailable")
    }

    public func readChatList(
        archived: Bool, before: String?, filter: String?, ifNot: String?, merged: Bool, sources: [String]?
    ) async throws -> VersionedReadResponse<ChatList> {
        try await readChatList(
            archived: archived, before: before, filter: filter, ifNot: ifNot, merged: merged, sources: sources,
            includeHidden: false)
    }

    public func readMessagingChatPage(
        _ target: ChatPageTarget?, before: String?, after: String?, around: MessageRef?, limit: Int?
    ) async throws -> ChatPage {
        try await readMessagingChatPage(
            target, before: before, after: after, around: around, limit: limit, includeHidden: false)
    }

    /// One setup step he doesn't need, or needs again: the others stay as Life holds them now, not as a screen last saw.
    public func changeSkippedSetupStep(_ id: String, isSkipped: Bool) async throws -> String {
        let skipped = try await readSkippedSetupSteps()
        return try await changeSetting(
            SettingChangeRequest(
                key: "setupSkipped", value: skipped.with(.string(id), isIn: isSkipped), confirmed: true))
    }
}

public struct MCPLifeAPI: LifeAPI {
    let client: MCPClient

    public init(client: MCPClient) { self.client = client }

    /// Only the card a push names (none once answered), with the counts: what a notification reads.
    public func readPendingOwnerRequests(pushId: String, for target: PairingTarget) async throws -> String {
        try await readPendingOwnerRequests(pushId: pushId, for: target, timeout: nil)
    }
    /// Notification-extension read of a push's card with a custom timeout budget (within iOS's ~28 s window).
    public func readPendingOwnerRequests(pushId: String, for target: PairingTarget, timeout: TimeInterval?) async throws
        -> String
    {
        try await client.call("read_pending_owner_requests", PushRead(pushId: pushId), for: target, timeout: timeout)
    }
    public func readDesignCatalog(ifNot: String?) async throws -> VersionedReadResponse<DesignCatalog> {
        try await VersionedReadResponse.decoded(
            try await client.call("read_design_catalog", ifNot.map { ["ifNot": $0] } ?? [:]),
            parse: DesignCatalog.parsed)
    }
    private struct ConversationRead: Encodable {
        let before: String?
        let beforeId: Int?
        let ifNot: String?
        let includeHidden: Bool?
    }

    public func readLifeConversation(
        before: String?, beforeId: Int? = nil, ifNot: String?, includeHidden: Bool = false
    ) async throws
        -> VersionedReadResponse<ThreadRead>
    {
        try await VersionedReadResponse.decoded(
            try await client.call(
                "read_life_conversation",
                ConversationRead(
                    before: before, beforeId: beforeId, ifNot: ifNot, includeHidden: includeHidden ? true : nil)),
            parse: ThreadRead.parsed)
    }
    public func readLifeConversation(pushId: String, for target: PairingTarget, timeout: TimeInterval? = nil)
        async throws -> ThreadRead
    {
        let text: String = try await client.call(
            "read_life_conversation", ["pushId": pushId], for: target, timeout: timeout)
        return try ThreadRead.parsed(text)
    }
    public func fetch(_ ref: String, for target: PairingTarget) async throws -> String {
        try await client.call("fetch", ["id": ref], for: target)
    }
    public func readPeopleAndOrganizationPictures(_ ids: [String]) async throws -> PersonPictures {
        try await decodeWire(
            try await client.call("read_people_and_organization_pictures", ["ids": ids]), as: PersonPictures.self)
    }
    public func readPeopleAndOrganizationPictures(
        _ ids: [String], for target: PairingTarget, timeout: TimeInterval
    ) async throws -> PersonPictures {
        try await decodeWire(
            try await client.call(
                "read_people_and_organization_pictures", ["ids": ids], for: target, timeout: timeout),
            as: PersonPictures.self)
    }
    public func readMatter(_ id: String, for target: PairingTarget) async throws -> String {
        try await client.call("read_matter", ["id": id], for: target)
    }
    public func readProject(_ id: String, for target: PairingTarget) async throws -> String {
        try await client.call("read_matters", ["project": id], for: target)
    }
    public func readPeople(ifNot: String?, includeHidden: Bool = false) async throws
        -> VersionedReadResponse<PeopleList>
    {
        try await VersionedReadResponse.decoded(
            try await readPages(
                "read_people_and_organizations", field: "people", ifNot: ifNot,
                includeHidden: includeHidden ? true : nil),
            parse: PeopleList.parsed)
    }
    public func readIntegrations() async throws -> VersionedReadResponse<IntegrationList> {
        try await VersionedReadResponse.decoded(
            try await client.call("read_integrations", [String: String]()), parse: IntegrationList.parsed)
    }
    public func readComputerLoad() async throws -> VersionedReadResponse<ComputerLoad> {
        try await VersionedReadResponse.decoded(
            try await client.call("read_system_resource_samples", [String: String]()), parse: ComputerLoad.parsed)
    }
    public func readScreenWordsToday() async throws -> VersionedReadResponse<ScreenToday> {
        try await VersionedReadResponse.decoded(
            try await client.call("read_screen_words_today", [String: String]()), parse: ScreenToday.parsed)
    }
    public func readHeyLifeReadiness() async throws -> HeyLifeReadiness {
        try HeyLifeReadiness.parsed(try await client.call("read_hey_life_readiness", [String: String]()))
    }
    public func readHeyLifeRequestEnd(lines: [String]) async throws -> HeyLifeRequestEndReply {
        // Life gives up after 3 s; an answer much later than that is about words he has long gone past.
        let answer = try await client.call("read_hey_life_request_end", ["lines": lines], timeout: 5)
        return try JSONDecoder.wire.decode(HeyLifeRequestEndReply.self, from: Data(answer.utf8))
    }
    public func readSettings(ifNot: String?) async throws -> VersionedReadResponse<SettingsView> {
        try await VersionedReadResponse.decoded(
            try await client.call("read_settings", ReadPageRequest(ifNot: ifNot)), parse: SettingsView.parsed)
    }
    public func readSetting(_ key: String) async throws -> Setting? {
        try SettingsView.parsed(try await client.call("read_settings", ["key": key])).setting(key)
    }
    public func readYesterdayNotifications() async throws -> YesterdayNotifications? {
        try SettingsView.parsed(try await client.call("read_settings", ["section": "notifications"])).yesterday
    }

    private struct PhoneSearchRequest: Encodable {
        let query: String
        let tier: String
        let limit: Int?
    }

    public func searchPhone(query: String, tier: PhoneSearchReply.Tier, limit: Int? = nil) async throws
        -> PhoneSearchReply
    {
        try PhoneSearchReply.parsed(
            try await client.call(
                "search_phone",
                PhoneSearchRequest(query: query, tier: tier.rawValue, limit: limit)))
    }

    private struct ChatSearchRequest: Encodable {
        let q: String
        let limit: Int?
    }

    public func searchChatMessages(q: String, limit: Int? = nil) async throws -> ChatMessageSearchReply {
        try ChatMessageSearchReply.parsed(
            try await client.call("search_chat_messages", ChatSearchRequest(q: q, limit: limit)))
    }
    public func readSkippedSetupSteps() async throws -> SettingValue {
        guard let skipped = try await readSetting("setupSkipped") else { throw URLError(.cannotParseResponse) }
        return skipped.value
    }
    public func readAIAccounts() async throws -> AIAccountsOverview? {
        try SettingsView.parsed(try await client.call("read_settings", ["section": "ai"])).aiOverview
    }
    public func readModelSpending(month: String?) async throws -> ModelSpending {
        try ModelSpending.parsed(
            try await client.call("read_model_spending", ["month": month].compactMapValues(\.self)))
    }
    public func changeSetting(_ request: SettingChangeRequest) async throws -> String {
        try await client.call("change_setting", request)
    }
    public func readInstructions(history: Bool, ifNot: String?) async throws -> VersionedReadResponse<InstructionsView>
    {
        try await VersionedReadResponse.decoded(
            try await readPages("read_instructions", field: "history", ifNot: ifNot, history: history),
            parse: InstructionsView.parsed)
    }
    public func applyOwnerInstruction(_ request: InstructionRequest) async throws -> String {
        try await client.call("apply_owner_instruction", request)
    }
    public func deleteInstruction(_ id: String, said: String) async throws -> String {
        try await delete(id, said: said)
    }
    public func forgetScreen(from: Date, to: Date, said: String) async throws {
        do {
            // A whole day of screen takes longer than one line.
            _ = try await delete(
                "screen-words:\(from.formatted(.wire))/\(to.formatted(.wire))", said: said, timeout: 60)
        } catch MCPError.refused(let why) where why.contains("no screen words") {
        } catch MCPError.failed(let why) where why.contains("no screen words") {
        }
    }
    /// The preview, then the write on its `confirm`.
    private func delete(_ ref: String, said: String, timeout: TimeInterval? = nil) async throws -> String {
        struct Preview: Decodable { let confirm: String }
        var deletion = Deletion(refs: [ref], said: said)
        let preview = try await client.call("delete_from_memory", deletion, timeout: timeout)
        deletion.confirm = try JSONDecoder.json().decode(Preview.self, from: Data(preview.utf8)).confirm
        return try await client.call("delete_from_memory", deletion, timeout: timeout)
    }
    public func removeSavedLine(_ ref: String, said: String, confirm: String?) async throws -> SavedLineAnswer {
        // It takes the cards back, reads the day again and changes the to-do list before it answers.
        let text = try await client.call(
            "delete_from_memory", Deletion(refs: [ref], said: said, confirm: confirm), timeout: 60)
        return try await decodeWire(text, as: SavedLineAnswer.self)
    }

    public func openMacSetupStep(_ step: String) async throws -> String {
        try await client.call("open_mac_setup_step", ["step": step])
    }
    public func revokePairedApp(_ client: String, confirmed: Bool) async throws -> String {
        struct Revoke: Encodable, Sendable {
            let client: String
            let confirmed: Bool
        }
        return try await self.client.call("revoke_paired_app", Revoke(client: client, confirmed: confirmed))
    }
    public func mintPairingCode() async throws -> MintedPairingCode {
        try await decodeWire(try await client.call("mint_pairing_code", [String: String]()), as: MintedPairingCode.self)
    }
    public func readConnectedLives(peer: String?) async throws -> VersionedReadResponse<ConnectedLives> {
        struct Read: Encodable, Sendable {
            let limit = 100
            let peer: String?
        }
        return try await VersionedReadResponse.decoded(
            try await client.call("read_connected_lives", Read(peer: peer)), parse: ConnectedLives.parsed)
    }
    public func manageConnectedLife(_ change: ConnectedLifeChange) async throws -> String {
        try await client.call("manage_connected_life", change)
    }
    public func sleepHost() async throws -> String {
        try await client.call("sleep_host", ["confirmed": true])
    }
    public func changeAIAccount(_ request: AIAccountChangeRequest) async throws -> AIAccountChanged {
        do {
            // Longer than the computer's own wait for the provider.
            let text = try await client.call("change_ai_account", request, timeout: 160)
            return try await decodeWire(text, as: AIAccountChanged.self)
        } catch {
            switch MCPError.of(error) {
            case .refused, .invalidArguments, .alreadyRemoved, .needsUpdate, .notPaired, .unknownPhone, .wrongCode,
                .offline:
                throw error
            // An older Life has no such tool (the MCP SDK's words): nothing was asked.
            case .failed("Tool change_ai_account not found"):
                throw MCPError.needsUpdate("Update Life on your computer to do this from here.")
            case .unreachable, .failed, .timedOut, .streamDropped, .gone, .cancelled: return request.unsure
            }
        }
    }
    public func changeDesign(_ change: DesignChange) async throws -> String {
        try await client.call("change_design", ["change": change])
    }
    public func changeDirectoryEntry(_ change: DirectoryEntryChange) async throws -> String {
        try await client.call("change_directory_entry", change)
    }
    public func readRegisteredAgents(ifNot: String?) async throws -> VersionedReadResponse<RegisteredAgents> {
        try await VersionedReadResponse.decoded(
            try await readPages("read_registered_agents", field: "agents", ifNot: ifNot), parse: RegisteredAgents.parsed
        )
    }
    private struct AgentWorkRead: Encodable {
        let ifNot: String?
        let includeHidden: Bool?
    }

    public func readAgentWork(ifNot: String?, includeHidden: Bool = false) async throws
        -> VersionedReadResponse<AgentWorkNow>
    {
        try await VersionedReadResponse.decoded(
            try await client.call(
                "read_agent_work", AgentWorkRead(ifNot: ifNot, includeHidden: includeHidden ? true : nil)),
            parse: AgentWorkNow.parsed)
    }
    public func readNextCalendarEvent() async throws -> NextCalendarEvent {
        try NextCalendarEvent.parsed(try await client.call("read_next_calendar_event", [String: String]()))
    }
    public func changeRegisteredAgent(_ change: AgentSettingChange) async throws -> String {
        try await client.call("change_registered_agent", change)
    }

    @preconcurrency
    public func answerRequestForOwner(
        _ answer: AnswerRequest, answerKey: String, for target: PairingTarget,
        onProgress: @escaping @Sendable (Data) -> Void
    ) async throws -> String {
        try await client.call(
            "answer_request_for_owner", answer, answerKey: answerKey, isFromChat: answer.isFromChat, for: target,
            onProgress: onProgress)
    }

    public func readAppointment(
        _ key: AppointmentKey, for target: PairingTarget, timeout: TimeInterval? = nil
    ) async throws -> String {
        let arguments =
            switch key {
            case .pushId(let id): ["pushId": id]
            case .appointment(let id): ["appointment": id]
            }
        return try await client.call("read_life_calendar_appointment", arguments, for: target, timeout: timeout)
    }

    public func readChatNotification(
        pushId: String? = nil, chat: String? = nil, for target: PairingTarget, timeout: TimeInterval? = nil
    ) async throws -> String {
        var arguments: [String: String] = [:]
        if let pushId { arguments["pushId"] = pushId }
        if let chat { arguments["chat"] = chat }
        return try await client.call("read_chat_notification", arguments, for: target, timeout: timeout)
    }

    public func removeOrRestoreLifeAppointment(
        _ appointment: String, isOn: Bool, for target: PairingTarget
    ) async throws -> String {
        try await client.call(
            "remove_or_restore_life_appointment", ["action": isOn ? "restore" : "remove", "appointment": appointment],
            for: target)
    }

    public func holdMatter(_ id: String, isHis: Bool, for target: PairingTarget) async throws -> String {
        let correction = ["kind": "matter-holder", "matter": id, "holder": isHis ? "owner" : "life"]
        return try await client.call("correct_memory", MatterCorrection(correction: correction), for: target)
    }

    public func closeMatter(_ id: String, isDropped: Bool, for target: PairingTarget) async throws -> String {
        var correction = ["kind": "outdated", "matter": id]
        if isDropped { correction["outcome"] = "dropped" }
        return try await client.call("correct_memory", MatterCorrection(correction: correction), for: target)
    }

    public func answerReminder(_ answer: ReminderAnswer, for target: PairingTarget) async throws -> ReminderAnswered {
        let text = try await client.call(
            "ask_life", MainSessionRequest.reminder(answer), answerKey: UUID().uuidString, for: target)
        return try ReminderAnswered.parsed(text)
    }

    public func ringing(_ ringing: PhoneRinging, for target: PairingTarget) async throws -> PhoneRings {
        try PhoneRings.parsed(
            await client.call("ask_life", MainSessionRequest.ringing(ringing), answerKey: nil, for: target))
    }

    @preconcurrency
    public func askLife(
        _ request: MainSessionRequest, answerKey: String?, onProgress: @escaping @Sendable (Data) -> Void
    ) async throws -> String {
        // Even his presence takes the stream's 15 s idle limit: a cold session opens in about 8.
        try await client.call("ask_life", request, answerKey: answerKey, onProgress: onProgress)
    }

    public func saveOwnerWordsToMemory(_ said: String) async throws -> String {
        try await client.call("save_owner_words_to_memory", ["said": said])
    }

    public func addTodoItem(_ item: TodoItemAdded) async throws -> String {
        try await client.call("change_todo_item", item)
    }

    @preconcurrency
    public func uploadFile(
        _ file: URL, type: String, chat: ChatRef?, for target: PairingTarget,
        sent: @escaping @Sendable (Int64) -> Void
    ) async throws -> String {
        try await client.uploadFile(file, type: type, chat: chat, for: target, sent: sent)
    }

    public func readFile(_ id: String, for target: PairingTarget) async throws -> URL {
        try await client.readFile(id, for: target)
    }

    public func readNotificationSound(_ id: String, for target: PairingTarget) async throws -> URL {
        try await client.readNotificationSound(id, for: target)
    }

    public func readArtifactPreview(_ ref: ArtifactRef, for target: PairingTarget) async throws
        -> ArtifactPreviewPayload
    {
        try await client.readArtifactPreview(ref, for: target)
    }

    public func readCardFile(_ card: String, index: Int, thumb: Bool, for target: PairingTarget) async throws -> URL {
        try await client.readCardFile(card, index: index, thumb: thumb, for: target)
    }

    public func readReviewFile(_ card: String, index: Int, thumb: Bool, for target: PairingTarget) async throws -> URL {
        try await client.readReviewFile(card, index: index, thumb: thumb, for: target)
    }

    public func clearChatFileCache() { client.clearChatFileCache() }

    /// Kept out of `LifeConnection`: a slow file is not a sleeping Mac.
    public func readChatFile(token: String, form: ChatFileForm) async throws -> Data {
        try await client.readChatFile(token, form: form)
    }

    public func readChatList(
        archived: Bool, before: String?, filter: String?, ifNot: String?, merged: Bool, sources: [String]?,
        includeHidden: Bool = false
    ) async throws -> VersionedReadResponse<ChatList> {
        try await VersionedReadResponse.decoded(
            try await client.call(
                "read_chat_list",
                ChatListArguments(
                    archived: archived ? true : nil, before: before, filter: filter, ifNot: ifNot,
                    includeHidden: includeHidden ? true : nil, merged: merged ? true : nil, sources: sources)),
            parse: ChatList.parsed)
    }

    public func readMessagingChatPage(
        _ target: ChatPageTarget?, before: String?, after: String?, around: MessageRef?, limit: Int?,
        includeHidden: Bool = false
    ) async throws -> ChatPage {
        var arguments = ChatPageArguments(
            before: before, after: after, around: around, limit: limit, includeHidden: includeHidden ? true : nil)
        switch target {
        case .chat(let chat)?: arguments.chat = chat
        case .person(let person)?: arguments.person = person
        case nil: break  // `around` alone: Life names the chat holding the message
        }

        return try await decodeWire(try await client.call("read_messaging_chat_page", arguments), as: ChatPage.self)
    }

    public func readMessageVersions(message: MessageRef) async throws -> VersionedReadResponse<MessageVersions> {
        try await VersionedReadResponse.decoded(
            try await client.call("read_message_versions", ["message": message]), parse: MessageVersions.parsed)
    }

    public func changeLocalChatState(_ change: ChatMarksChange) async throws -> String {
        try await client.call("change_local_chat_state", change)
    }

    public func changeSetting(_ signal: ChatSignal, sources: [String: Bool]) async throws -> String {
        try await client.call("change_setting", SignalChange(changes: [.init(key: signal.settingKey, value: sources)]))
    }

    public func pollChatChanges(cursor: String?, wait: Duration) async throws -> ChatChangedPoll {
        try await decodeWire(
            try await client.poll("chat.changed", cursor: cursor, wait: wait), as: ChatChangedPoll.self)
    }

    public func actInChat(_ act: ChatAct) async throws -> String {
        try await client.call("act_in_chat", act)
    }

    public func reconnectMessagingNetwork(_ request: NetworkReconnectRequest) async throws -> NetworkReconnectReply {
        let text = try await client.call(
            "reconnect_messaging_network", request, timeout: 40, requiresMacLink: true, onProgress: { _ in })
        return try NetworkReconnectReply.parsed(text)
    }

    public func removeMessagingNetwork(_ request: NetworkRemoveRequest) async throws -> NetworkRemoveReply {
        try await decodeWire(
            try await client.call("remove_messaging_network", request, timeout: 60), as: NetworkRemoveReply.self)
    }

    public func estimateHistory(from: String) async throws -> HistoryEstimate {
        try await decodeWire(
            try await client.call("estimate_history", HistoryEstimateRequest(from: from)), as: HistoryEstimate.self)
    }

    public func readVoiceNoteTranscript(message: MessageRef) async throws -> VoiceNoteWords {
        try await decodeWire(
            try await client.call("read_voice_note_transcript", ["message": message]), as: VoiceNoteWords.self)
    }

    public func adaptMessageToChatLanguage(_ text: String, into: String, chat: ChatRef) async throws -> TranslatedText {
        try await decodeWire(
            try await client.call(
                "adapt_message_to_chat_language", ["chat": chat.description, "into": into, "text": text]),
            as: TranslatedText.self)
    }

    public func webAddressProof(
        _ proof: WebAddressProof.Proof?, for target: PairingTarget
    ) async throws -> WebAddressProof.Answer {
        try await client.webAddressProof(proof, for: target)
    }

    public func signIn(_ form: SiteSignIn.Form, for target: PairingTarget) async throws -> SiteSignIn.Answer {
        try await client.signIn(form, path: "sign-in", for: target)
    }

    public func isHostWindow(for target: PairingTarget) async throws -> Bool {
        try await client.isHostWindow(for: target)
    }

    public func changeEncryption(password: String?, deleteOriginal: Int64?, for target: PairingTarget) async throws
        -> EncryptionAnswer
    {
        try await client.changeEncryption(password: password, deleteOriginal: deleteOriginal, for: target)
    }

    public func runAsAdmin(_ form: AdminRun.Form, for target: PairingTarget) async throws -> AdminRun.Answer {
        try await client.runAsAdmin(form, for: target)
    }

    public func enterSignInCode(_ code: SiteSignIn.Code, for target: PairingTarget) async throws -> SiteSignIn.Answer {
        try await client.signIn(code, path: "sign-in/code", for: target)
    }

    public func enterOnePasswordCode(
        _ request: SiteSignIn.OnePasswordCodeRequest, for target: PairingTarget
    ) async throws -> SiteSignIn.Answer {
        try await client.signIn(request, path: "sign-in/code/1password", for: target)
    }

    public func approveSignIn(
        _ request: SiteSignIn.ApproveRequest, for target: PairingTarget
    ) async throws -> SiteSignIn.Answer {
        try await client.signIn(request, path: "sign-in/approve", for: target)
    }

    public func browserTurn(_ look: BrowserTurn.LookRequest, for target: PairingTarget) async throws
        -> BrowserTurn.Answer
    {
        try await client.browserTurn(look, for: target)
    }

    public func signInMatches(_ request: SiteSignIn.MatchesRequest, for target: PairingTarget) async throws
        -> SiteSignIn.MatchesAnswer
    {
        try await client.signInMatches(request, for: target)
    }

    public func signInWithOnePassword(_ request: SiteSignIn.OnePasswordSignIn, for target: PairingTarget) async throws
        -> SiteSignIn.Answer
    {
        try await client.signIn(request, path: "sign-in/1password", for: target)
    }

    public func readVaultItems(for target: PairingTarget) async throws -> CodeSaves? {
        try await client.readVaultItems(for: target)
    }

    public func replaceVaultItems(_ replace: CodeSaves.Replace, for target: PairingTarget) async throws {
        try await client.replaceVaultItems(replace, for: target)
    }

    public func readCodeSaves(for target: PairingTarget) async throws -> CodeSaves? {
        try await client.readCodeSaves(for: target)
    }

    public func changeCodeSaves(_ change: CodeSaves.Change, for target: PairingTarget) async throws {
        try await client.changeCodeSaves(change, for: target)
    }

    public func readOnePasswordStatus() async throws -> VaultOnePassword.Status {
        try await client.readOnePasswordStatus()
    }

    public func connectOnePassword(_ connect: VaultOnePassword.Connect) async throws -> VaultOnePassword.Status {
        try await client.connectOnePassword(connect)
    }

    public func disconnectOnePassword() async throws -> VaultOnePassword.Status {
        try await client.disconnectOnePassword()
    }

    public func readRetainedSessions() async throws -> [SiteSignIn.RetainedSession] {
        try await client.readRetainedSessions()
    }

    public func revokeRetainedSession(id: String) async throws -> SiteSignIn.RevokeSessionOutcome {
        try await client.revokeRetainedSession(id: id)
    }

    @preconcurrency
    public func viewComputerScreen(_ hear: @escaping @Sendable (ComputerScreen.Heard) -> Void) async throws {
        try await client.viewComputerScreen(hear)
    }

    public func readComputerStill() async throws -> ComputerScreen.Still { try await client.readComputerStill() }

    public func startUnlock() async throws -> UnlockStartAnswer { try await client.startUnlock() }

    public func finishUnlock(sealed: Data) async throws -> UnlockFinishAnswer {
        try await client.finishUnlock(sealed: sealed)
    }

    public func sendComputerScreenInput(_ batch: ComputerScreen.Batch) async throws {
        try await client.sendComputerScreenInput(batch)
    }

    public func readComputerClipboard(view: String) async throws -> ComputerScreen.ClipboardContent {
        try await client.readComputerClipboard(view: view)
    }

    public func writeComputerClipboard(_ write: ComputerScreen.ClipboardWrite) async throws {
        try await client.writeComputerClipboard(write)
    }

    public func fillCard(_ write: ComputerScreen.CardWrite) async throws -> Set<ComputerScreen.CardPart.Kind> {
        try await client.fillCard(write)
    }

    public func readHostBackup() async throws -> HostBackup { try await client.readHostBackup() }

    public func startHostBackup(_ folder: String) async throws -> String { try await client.startHostBackup(folder) }

    public func saidBackupKeyKept(keyId: String) async throws { try await client.saidBackupKeyKept(keyId: keyId) }

    public func askForRecoveryKey() async throws -> String? { try await client.askForRecoveryKey() }

    public func readComputerSignIn() async throws -> ComputerSignInOffer { try await client.readComputerSignIn() }

    public func startComputerSignIn(_ body: [String: String]) async throws -> ComputerSignInStart {
        try await client.startComputerSignIn(body)
    }

    public func finishComputerSignIn(flow: String, callback: String) async throws {
        try await client.finishComputerSignIn(flow: flow, callback: callback)
    }

    public func cancelComputerSignIn(flow: String) async throws {
        try await client.cancelComputerSignIn(flow: flow)
    }

    public func readGoogleAccounts() async throws -> GoogleAccounts { try await client.readGoogleAccounts() }

    public func removeGoogleAccount(_ address: String) async throws { try await client.removeGoogleAccount(address) }

    public func makeNewPhoneCode() async throws -> NewPhoneCode { try await client.makeNewPhoneCode() }

    public func sendTestNotification() async throws -> Bool { try await client.sendTestNotification() }

    public func proposePluginAction(
        pluginId: String, action: String, params: [String: PluginAnnotation.Action.ParamValue]?
    ) async throws -> PluginActionProposalResponse {
        try await client.proposePluginAction(pluginId: pluginId, action: action, params: params)
    }

    public func continueRuntimeApproval(id: String) async throws {
        try await client.continueRuntimeApproval(id: id)
    }

    public func reportToDeveloper(_ report: PhoneReport.Submission) async throws {
        try await client.reportToDeveloper(report)
    }

    public func readActivityOffer() async throws -> ActivityOffer? { try await client.readActivityOffer() }
    public func confirmActivity(_ code: ActivityConfirmation?) async throws { try await client.confirmActivity(code) }

    public func setLiveActivityToken(_ hex: String, askId: UUID?) async throws {
        try await client.setLiveActivityToken(hex, askId: askId)
    }

    public func clearLiveActivityTokens() async throws {
        try await client.clearLiveActivityTokens()
    }

    public func submitOwnerComposedMessage(_ card: OwnerComposedMessage, for target: PairingTarget) async throws
        -> OwnerMessageSubmission
    {
        try await decodeWire(
            try await client.call(
                "submit_request_for_owner", ["typed": card], for: target,
                timeout: card.draft.files?.isEmpty == false ? MCPClient.askWithFilesTimeoutSeconds : nil),
            as: OwnerMessageSubmission.self)
    }
}

/// `read_chat_list`'s arguments, each absent while unset.
private struct ChatListArguments: Encodable {
    let archived: Bool?
    let before: String?
    let filter: String?
    let ifNot: String?
    let includeHidden: Bool?
    let merged: Bool?
    let sources: [String]?
}

/// `read_messaging_chat_page`'s arguments: one of `chat` and `person`, at most one of `before`, `after` and `around`.
private struct ChatPageArguments: Encodable {
    var chat: ChatRef?
    var person: String?
    let before: String?
    let after: String?
    let around: MessageRef?
    let limit: Int?
    let includeHidden: Bool?
}

/// `change_setting`'s arguments for one signal's whole value.
private struct SignalChange: Encodable {
    struct Change: Encodable {
        let key: String
        let value: [String: Bool]
    }

    let changes: [Change]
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

/// `read_pending_owner_requests`' arguments for one push's card.
private struct PushRead: Encodable, Sendable {
    let pushId: String
}

private struct Deletion: Encodable, Sendable {
    let refs: [String]
    let said: String
    var confirm: String?
}
