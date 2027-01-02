import LifeWire
import Foundation
import Wire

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

    public func reconnectMessagingNetwork(_ request: BridgeSignInRequest) async throws -> BridgeSignInReply {
        let arguments = NetworkReconnectArguments(
            network: request.network, flow: request.flow, loginId: request.loginId, stepId: request.stepId,
            type: request.type, answers: request.answers?.isEmpty == false ? request.answers : nil)
        let text = try await client.call(
            "reconnect_messaging_network", arguments, timeout: 40, requiresMacLink: true, onProgress: { _ in })
        return try BridgeSignInReply.parsed(text)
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

    public func purchase(_ approval: PurchaseApproval, browser: String, for target: PairingTarget) async throws
        -> PurchaseApproval.Outcome
    {
        try await client.purchase(approval, browser: browser, for: target)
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

    @preconcurrency public func streamBrowserTurn(
        ref: String, cardVersion: String, viewport: BrowserTurn.Viewport?, for target: PairingTarget,
        hear: @escaping @Sendable (BrowserTurnStream.Heard) -> Void
    ) async throws {
        try await client.streamBrowserTurn(
            ref: ref, cardVersion: cardVersion, viewport: viewport, for: target, hear: hear)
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

    public func setOnePasswordAutoSignIn(_ change: VaultOnePassword.AutoSignIn) async throws -> VaultOnePassword.Status
    {
        try await client.setOnePasswordAutoSignIn(change)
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

    public func fillBrowserTurnCard(_ write: BrowserTurn.CardWrite, for target: PairingTarget) async throws
        -> Set<BrowserTurn.CardPart.Kind>
    {
        try await client.fillBrowserTurnCard(write, for: target)
    }

    public func handoffBrowserTurn(ref: String, cardVersion: String, for target: PairingTarget) async throws
        -> BrowserTurn.Handoff
    {
        try await client.handoffBrowserTurn(ref: ref, cardVersion: cardVersion, for: target)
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

/// The connector accepts only these six fields. External browser sign-in belongs to the local Mac host.
private struct NetworkReconnectArguments: Encodable {
    let network: String
    let flow: String?
    let loginId: String?
    let stepId: String?
    let type: String?
    let answers: [String: String]?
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
