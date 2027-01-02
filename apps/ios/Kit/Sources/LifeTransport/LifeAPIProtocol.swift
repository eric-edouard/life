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
    /// A handed-over page as it moves (`GET /browser-turn/stream`), until it is over or the caller's task is.
    func streamBrowserTurn(
        ref: String, cardVersion: String, viewport: BrowserTurn.Viewport?, for target: PairingTarget,
        hear: @escaping @Sendable (BrowserTurnStream.Heard) -> Void
    ) async throws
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
    /// Turn "Sign in without asking" on or off (`POST /vault/1password/auto-sign-in`).
    func setOnePasswordAutoSignIn(_ change: VaultOnePassword.AutoSignIn) async throws -> VaultOnePassword.Status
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
    /// Types his card into the card's open checkout browser (`POST /browser-turn/card`, phone over Mac link only).
    func fillBrowserTurnCard(_ write: BrowserTurn.CardWrite, for target: PairingTarget) async throws
        -> Set<BrowserTurn.CardPart.Kind>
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

    @preconcurrency public func streamBrowserTurn(
        ref _: String, cardVersion _: String, viewport _: BrowserTurn.Viewport?, for _: PairingTarget,
        hear _: @escaping @Sendable (BrowserTurnStream.Heard) -> Void
    ) async throws {
        throw MCPError.needsUpdate("This Life doesn’t stream a page.")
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
