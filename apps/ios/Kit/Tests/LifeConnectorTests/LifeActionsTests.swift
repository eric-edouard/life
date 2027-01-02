@testable import LifeActions
@testable import LifeCache
@testable import LifeThreadState
@testable import LifeTransport
@testable import LifeWire
import Foundation
import Synchronization
import Testing
import Wire

let lifeA = testURL("https://life-a.example.test")

/// A Life whose answers a test scripts; progress messages are given as the real stream gives them.
final class FakeLife: LifeAPI, @unchecked Sendable {
    var answers: [@Sendable (@Sendable (Data) -> Void) throws -> String] = []
    let keys = Mutex<[String]>([])
    let requests = Mutex<[AnswerRequest]>([])
    /// The ids each `read_people_and_organization_pictures` asked; while `picturesDown`, it fails.
    let pictureCalls = Mutex<[[String]]>([])
    let picturesDown = Mutex(false)
    /// Awaited before each `read_people_and_organization_pictures` answers: a test holds a call there.
    var picturesHeld: @Sendable () async -> Void = {}

    func readPendingOwnerRequests(pushId _: String, for _: PairingTarget) -> String { "{}" }
    func readDesignCatalog(ifNot _: String?) async throws -> VersionedReadResponse<DesignCatalog> {
        try await VersionedReadResponse.decoded("{}", parse: DesignCatalog.parsed)
    }
    /// Optional handler for paginated `read_life_conversation` calls in tests.
    var conversationPage: (@Sendable (String?, Int?, String?) async throws -> VersionedReadResponse<ThreadRead>)?
    let conversationCalls = Mutex<[(before: String?, beforeId: Int?, ifNot: String?)]>([])

    func readLifeConversation(before: String?, beforeId: Int?, ifNot: String?, includeHidden _: Bool) async throws
        -> VersionedReadResponse<ThreadRead>
    {
        conversationCalls.withLock { $0.append((before, beforeId, ifNot)) }
        if let conversationPage {
            return try await conversationPage(before, beforeId, ifNot)
        }
        return try await VersionedReadResponse.decoded("{}", parse: ThreadRead.parsed)
    }
    /// What `fetch` answers: a test holds it, or fails it.
    var fetched: @Sendable () async throws -> String = { "" }
    var fetchedOrigins: [URL?] = []
    func fetch(_: String, for target: PairingTarget) async throws -> String {
        fetchedOrigins.append(target.origin)
        return try await fetched()
    }
    func readPeopleAndOrganizationPictures(
        _ ids: [String], for _: PairingTarget, timeout _: TimeInterval
    ) async throws -> PersonPictures { try await readPeopleAndOrganizationPictures(ids) }
    func readPeopleAndOrganizationPictures(_ ids: [String]) async throws -> PersonPictures {
        pictureCalls.withLock { $0.append(ids) }
        await picturesHeld()
        if picturesDown.withLock({ $0 }) { throw MCPError.unreachable }
        return try await decodeWire(
            try wireText("life/read_people_and_organization_pictures.json"), as: PersonPictures.self)
    }
    /// What `read_people_and_organizations` answers (the fixture by default).
    var peopleRead: @Sendable () throws -> String = { try wireText("life/read_people_and_organizations.json") }
    func readPeople(ifNot _: String?, includeHidden _: Bool) async throws -> VersionedReadResponse<PeopleList> {
        try await VersionedReadResponse.decoded(try peopleRead(), parse: PeopleList.parsed)
    }
    func readIntegrations() async throws -> VersionedReadResponse<IntegrationList> {
        try await VersionedReadResponse.decoded("[]", parse: IntegrationList.parsed)
    }
    var readinessRead: @Sendable () async throws -> String = {
        #"{"observedAt":"2026-12-21T12:00:00.000Z","missedWakeTurns":[],"wakes":{"verified":0,"refusedForVoice":0,"windowDays":7},"provider":{"lastAnswerAt":null,"lastFailureAt":null},"voiceServerReachable":true}"#
    }
    func readHeyLifeRequestEnd(lines: [String]) async throws -> HeyLifeRequestEndReply {
        HeyLifeRequestEndReply(last: nil)
    }
    func readComputerLoad() async throws -> VersionedReadResponse<ComputerLoad> {
        throw CancellationError()
    }
    func overviewRequest(
        method _: String, path _: String, query _: [URLQueryItem], body _: Data?, contentType _: String?,
        timeout _: TimeInterval, for _: PairingTarget
    ) async throws -> OverviewHTTPResponse {
        throw CancellationError()
    }
    func readScreenWordsToday() async throws -> VersionedReadResponse<ScreenToday> { throw CancellationError() }
    func forgetScreen(from _: Date, to _: Date, said _: String) async throws { throw CancellationError() }
    func readHeyLifeReadiness() async throws -> HeyLifeReadiness {
        try HeyLifeReadiness.parsed(try await readinessRead())
    }
    /// What `read_settings` answers (the design's by default): a test turns a switch, or fails it.
    var settingsRead: @Sendable () throws -> String = { try designText("read_settings") }
    func readSetting(_ key: String) async throws -> Setting? {
        try SettingsView.parsed(try settingsRead()).setting(key)
    }
    func readYesterdayNotifications() async throws -> YesterdayNotifications? { nil }
    /// `setupSkipped` as Life holds it.
    let skippedSteps = Mutex(SettingValue.null)
    func readSkippedSetupSteps() async throws -> SettingValue { skippedSteps.withLock { $0 } }
    func readAIAccounts() async throws -> AIAccountsOverview? { nil }
    func readModelSpending(month _: String?) async throws -> ModelSpending { ModelSpending(openRouter: nil) }
    func readSettings(ifNot _: String?) async throws -> VersionedReadResponse<SettingsView> {
        try await VersionedReadResponse.decoded(try settingsRead(), parse: SettingsView.parsed)
    }
    /// Each thing told, and what Life answers.
    let told = Mutex<[String]>([])
    let added = Mutex<[TodoItemAdded]>([])
    var toldAnswer: @Sendable () throws -> String = { "" }
    func saveOwnerWordsToMemory(_ said: String) throws -> String {
        told.withLock { $0.append(said) }
        return try toldAnswer()
    }
    func addTodoItem(_ item: TodoItemAdded) throws -> String {
        added.withLock { $0.append(item) }
        return try toldAnswer()
    }
    func changeSetting(_ request: SettingChangeRequest) -> String {
        for change in request.changes where change.key == "setupSkipped" {
            skippedSteps.withLock { $0 = change.value }
        }
        return "[]"
    }
    func readInstructions(history _: Bool, ifNot _: String?) async throws -> VersionedReadResponse<InstructionsView> {
        try await VersionedReadResponse.decoded(try designText("read_instructions"), parse: InstructionsView.parsed)
    }
    func readAppointment(_: AppointmentKey, for _: PairingTarget, timeout _: TimeInterval?) throws -> String {
        throw MCPError.failed("Appointment read is unavailable.")
    }
    func readChatNotification(pushId _: String?, chat _: String?, for _: PairingTarget, timeout _: TimeInterval?) throws
        -> String
    {
        throw MCPError.failed("Chat notification read is unavailable.")
    }
    func applyOwnerInstruction(_: InstructionRequest) -> String { "{}" }
    func openMacSetupStep(_: String) -> String { "{}" }
    func revokePairedApp(_: String, confirmed _: Bool) -> String { "{}" }
    func mintPairingCode() throws -> MintedPairingCode {
        try MintedPairingCode.parsed(try wireText("life/mint_pairing_code.json"))
    }
    func readConnectedLives(peer _: String?) async throws -> VersionedReadResponse<ConnectedLives> {
        throw CancellationError()
    }
    func manageConnectedLife(_: ConnectedLifeChange) -> String { "{}" }
    func sleepHost() -> String { "{}" }
    func changeAIAccount(_ request: AIAccountChangeRequest) -> AIAccountChanged { request.unsure }
    func changeDesign(_: DesignChange) -> String { "{}" }
    func changeDirectoryEntry(_: DirectoryEntryChange) -> String { "{}" }
    func readRegisteredAgents(ifNot _: String?) async throws -> VersionedReadResponse<RegisteredAgents> {
        try await VersionedReadResponse.decoded("{}", parse: RegisteredAgents.parsed)
    }
    func readAgentWork(ifNot _: String?, includeHidden _: Bool) async throws -> VersionedReadResponse<AgentWorkNow> {
        try await VersionedReadResponse.decoded(#"{"running":[],"finished":[]}"#, parse: AgentWorkNow.parsed)
    }
    func readNextCalendarEvent() throws -> NextCalendarEvent { NextCalendarEvent(event: nil) }
    func changeRegisteredAgent(_: AgentSettingChange) -> String { "{}" }
    func deleteInstruction(_: String, said _: String) -> String { "{}" }
    func removeSavedLine(_: String, said _: String, confirm _: String?) -> SavedLineAnswer { .removed() }
    var matterOrigins: [URL?] = []
    func readMatter(_: String, for target: PairingTarget) throws -> String {
        matterOrigins.append(target.origin)
        return try wireText("life/read_matter.json")
    }
    func removeOrRestoreLifeAppointment(_: String, isOn _: Bool, for _: PairingTarget) throws -> String {
        try wireText("life/remove_or_restore_life_appointment_removed.json")
    }

    /// What Ask Life's call does: its lines to `onProgress`, then its answer; the key each call came with is kept.
    var asked: @Sendable (@Sendable (Data) -> Void) async throws -> String = { _ in "{}" }
    let askedKeys = Mutex<[String?]>([])
    let askedRequests = Mutex<[MainSessionRequest]>([])
    /// Each `matter-holder` correction asked: the matter, and whether he takes it.
    let holds = Mutex<[(String, Bool)]>([])
    func holdMatter(_ id: String, isHis: Bool, for _: PairingTarget) -> String {
        holds.withLock { $0.append((id, isHis)) }
        return #"{"done":[]}"#
    }
    func closeMatter(_: String, isDropped _: Bool, for _: PairingTarget) -> String {
        #"{"done":[]}"#
    }
    func askLife(
        _ request: MainSessionRequest, answerKey: String?, onProgress: @escaping @Sendable (Data) -> Void
    ) async throws -> String {
        askedKeys.withLock { $0.append(answerKey) }
        askedRequests.withLock { $0.append(request) }
        return try await asked(onProgress)
    }

    func uploadFile(
        _: URL, type _: String, chat _: ChatRef?, for _: PairingTarget, sent _: @escaping @Sendable (Int64) -> Void
    ) -> String { "file_1" }
    func readFile(_: String, for _: PairingTarget) throws -> URL { throw MCPError.failed("unused") }
    /// The sounds this Life has, by id, and each one asked.
    let sounds = Mutex<[String: Data]>([:])
    let soundAsks = Mutex<[String]>([])
    /// How long a sound takes to come.
    let soundDelay = Mutex(Duration.zero)
    func readNotificationSound(_ id: String, for _: PairingTarget) async throws -> URL {
        soundAsks.withLock { $0.append(id) }
        try await Task.sleep(for: soundDelay.withLock { $0 })
        guard let data = sounds.withLock({ $0[id] }) else { throw MCPError.failed("no such sound") }
        let file = FileManager.default.temporaryDirectory.appending(path: UUID().uuidString)
        try data.write(to: file)
        return file
    }
    func readArtifactPreview(_: ArtifactRef, for _: PairingTarget) async throws -> ArtifactPreviewPayload {
        throw MCPError.failed("unused")
    }
    func readCardFile(_: String, index _: Int, thumb _: Bool, for _: PairingTarget) throws -> URL {
        throw MCPError.failed("unused")
    }
    func readReviewFile(_: String, index _: Int, thumb _: Bool, for _: PairingTarget) throws -> URL {
        throw MCPError.failed("unused")
    }
    let chatFileReads = Mutex(0)
    /// Each chat file asked, as "token form".
    let chatFileAsks = Mutex<[String]>([])
    func readChatFile(token: String, form: ChatFileForm) -> Data {
        chatFileReads.withLock { $0 += 1 }
        chatFileAsks.withLock { $0.append("\(token) \(form.rawValue)") }
        return Data()
    }
    /// Each `read_chat_list` asked, and what it answers (the fixtures by default).
    let listAsks = Mutex<[ChatListAsk]>([])
    /// Fakes a phone paired to send (the fixtures were written without its claim); a test of the unpaired phone sets its own.
    var listed: @Sendable (ChatListAsk) async throws -> String = {
        try wireText($0.archived ? "life/read_chat_list_archived.json" : "life/read_chat_list.json")
            .replacingOccurrences(of: #""state": "unknown""#, with: #""state": "ready""#)
            .replacingOccurrences(of: "\"sendsFromHere\": false", with: "\"sendsFromHere\": true")
    }
    func readChatList(
        archived: Bool, before: String?, filter: String?, ifNot: String?, merged: Bool, sources: [String]?,
        includeHidden: Bool
    ) async throws -> VersionedReadResponse<ChatList> {
        let ask = ChatListAsk(
            archived: archived, before: before, filter: filter, ifNot: ifNot, merged: merged, sources: sources,
            includeHidden: includeHidden)
        listAsks.withLock { $0.append(ask) }

        return try await VersionedReadResponse.decoded(try await listed(ask), parse: ChatList.parsed)
    }
    /// Each `read_messaging_chat_page` asked, and what it answers (the fixture by default).
    let pageAsks = Mutex<[ChatPageAsk]>([])
    var paged: @Sendable (ChatPageAsk) async throws -> String = { _ in
        try wireText("life/read_messaging_chat_page.json").replacingOccurrences(
            of: #""state": "unknown""#, with: #""state": "ready""#)
    }
    func readMessagingChatPage(
        _ target: ChatPageTarget?, before: String?, after: String?, around: MessageRef?, limit: Int?,
        includeHidden: Bool
    )
        async throws -> ChatPage
    {
        let ask = ChatPageAsk(
            target: target, before: before, after: after, around: around, limit: limit, includeHidden: includeHidden)
        pageAsks.withLock { $0.append(ask) }

        return try await decodeWire(try await paged(ask), as: ChatPage.self)
    }
    func readMessageVersions(message _: MessageRef) async throws -> VersionedReadResponse<MessageVersions> {
        try await VersionedReadResponse.decoded(
            try wireText("life/read_message_versions.json"), parse: MessageVersions.parsed)
    }
    /// Each `change_local_chat_state` asked, and what it answers: by default as Life does, a notify pick its scopes' notify as
    /// now kept (`change_local_chat_state_source`'s shape), any other chats' change the fixture.
    let markChanges = Mutex<[ChatMarksChange]>([])
    var marksChanged: @Sendable (ChatMarksChange) async throws -> String = { change in
        let scopes: [String]
        switch change.scope {
        case .chats(let chats):
            guard change.notify != nil else { return try wireText("life/change_local_chat_state.json") }
            scopes = chats.map(\.chat.description)
        case .person(let person): scopes = [person]
        case .matter(let matter): scopes = [matter]
        case .source(let source): scopes = [source]
        case .filter(let filter):
            let kept: [String: Any] = ["scope": "list", "filters": keptFilters(after: filter)]
            return String(decoding: try JSONSerialization.data(withJSONObject: ["marks": [kept]]), as: UTF8.self)
        }
        let kept = scopes.map { scope -> [String: Any] in
            if case .set(let notify) = change.notify { return ["scope": scope, "notify": notify.rawValue] }
            return ["scope": scope]
        }
        return String(decoding: try JSONSerialization.data(withJSONObject: ["marks": kept]), as: UTF8.self)
    }
    func changeLocalChatState(_ change: ChatMarksChange) async throws -> String {
        markChanges.withLock { $0.append(change) }
        return try await marksChanged(change)
    }
    /// Each signals switch recorded (`change_setting` of `messaging.<signal>`), and what it answers: by default as Life
    /// does, the signal as now kept (`change_setting`'s shape).
    let signalChanges = Mutex<[(ChatSignal, [String: Bool])]>([])
    var signalChanged: @Sendable (ChatSignal, [String: Bool]) async throws -> String = { signal, sources in
        let kept: [[String: Any]] = [
            ["default": [String: Bool](), "key": "messaging.\(signal.rawValue)", "value": sources]
        ]
        return String(decoding: try JSONSerialization.data(withJSONObject: kept), as: UTF8.self)
    }
    func changeSetting(_ signal: ChatSignal, sources: [String: Bool]) async throws -> String {
        signalChanges.withLock { $0.append((signal, sources)) }
        return try await signalChanged(signal, sources)
    }
    /// Each held poll asked: its cursor and wait; and what it answers (the fixture by default).
    let polls = Mutex<[(cursor: String?, wait: Duration)]>([])
    var polled: @Sendable () async throws -> String = { try wireText("life/events_poll_chat_changed.json") }
    func pollChatChanges(cursor: String?, wait: Duration) async throws -> ChatChangedPoll {
        polls.withLock { $0.append((cursor, wait)) }

        return try await decodeWire(try await polled(), as: ChatChangedPoll.self)
    }

    /// Each typed card asked, and what it answers (the fixture by default).
    let typedAsks = Mutex<[OwnerComposedMessage]>([])
    var typedAnswer: @Sendable (OwnerComposedMessage) async throws -> String = { _ in
        try wireText("life/submit_request_for_owner_typed.json")
    }
    /// Each chat act asked, and what it answers (done by default).
    let chatActs = Mutex<[ChatAct]>([])
    var actAnswer: @Sendable (ChatAct) async throws -> String = { _ in try wireText("life/act_in_chat_done.json") }
    func actInChat(_ act: ChatAct) async throws -> String {
        chatActs.withLock { $0.append(act) }
        return try await actAnswer(act)
    }
    func readVoiceNoteTranscript(message _: MessageRef) async throws -> VoiceNoteWords {
        try await decodeWire(try wireText("life/read_voice_note_transcript.json"), as: VoiceNoteWords.self)
    }
    let translations = Mutex<[(text: String, into: String)]>([])
    func adaptMessageToChatLanguage(_ text: String, into: String, chat _: ChatRef) async throws -> TranslatedText {
        translations.withLock { $0.append((text, into)) }

        return try await decodeWire(try wireText("life/adapt_message_to_chat_language.json"), as: TranslatedText.self)
    }
    let chatFileCacheClears = Mutex(0)
    func clearChatFileCache() { chatFileCacheClears.withLock { $0 += 1 } }

    func submitOwnerComposedMessage(_ card: OwnerComposedMessage, for _: PairingTarget) async throws
        -> OwnerMessageSubmission
    {
        typedAsks.withLock { $0.append(card) }

        return try await decodeWire(try await typedAnswer(card), as: OwnerMessageSubmission.self)
    }

    func reconnectMessagingNetwork(_: BridgeSignInRequest) async throws -> BridgeSignInReply {
        try await decodeWire(try wireText("life/reconnect_messaging_network_done.json"), as: BridgeSignInReply.self)
    }
    func removeMessagingNetwork(_ request: NetworkRemoveRequest) async throws -> NetworkRemoveReply {
        NetworkRemoveReply(network: request.network, label: request.network.capitalized, removed: true)
    }
    func estimateHistory(from: String) async throws -> HistoryEstimate {
        HistoryEstimate(
            from: from, hours: 3, tokens: 6_000_000, usd: 4.2, engine: "openrouter", engineLabel: "OpenRouter",
            isBilled: true)
    }
    func webAddressProof(_: WebAddressProof.Proof?, for _: PairingTarget)
        -> WebAddressProof.Answer
    { .later }
    func signIn(_: SiteSignIn.Form, for _: PairingTarget) async throws -> SiteSignIn.Answer {
        SiteSignIn.Answer(outcome: .codeNeeded, why: "the site asked a code")
    }
    func enterSignInCode(_: SiteSignIn.Code, for _: PairingTarget) async throws -> SiteSignIn.Answer {
        SiteSignIn.Answer(outcome: .signedIn, why: "signed in")
    }
    func enterOnePasswordCode(
        _: SiteSignIn.OnePasswordCodeRequest, for _: PairingTarget
    ) async throws -> SiteSignIn.Answer {
        SiteSignIn.Answer(outcome: .signedIn, why: "signed in")
    }
    func approveSignIn(_: SiteSignIn.ApproveRequest, for _: PairingTarget) async throws -> SiteSignIn.Answer {
        SiteSignIn.Answer(outcome: .signedIn, why: "signed in")
    }
    func browserTurn(_: BrowserTurn.LookRequest, for _: PairingTarget) async throws -> BrowserTurn.Answer {
        BrowserTurn.Answer(outcome: .signedIn, why: "signed in")
    }
    func fillBrowserTurnCard(_: BrowserTurn.CardWrite, for _: PairingTarget) async throws
        -> Set<BrowserTurn.CardPart.Kind>
    {
        []
    }
    func handoffBrowserTurn(ref _: String, cardVersion _: String, for _: PairingTarget) async throws
        -> BrowserTurn.Handoff
    {
        BrowserTurn.Handoff(url: "https://shop.example/checkout", host: "shop.example", cookies: [])
    }
    func signInMatches(_: SiteSignIn.MatchesRequest, for _: PairingTarget) -> SiteSignIn.MatchesAnswer {
        SiteSignIn.MatchesAnswer(matches: [])
    }
    func signInWithOnePassword(_: SiteSignIn.OnePasswordSignIn, for _: PairingTarget) -> SiteSignIn.Answer {
        SiteSignIn.Answer(outcome: .signedIn, why: "signed in")
    }
    func purchase(_: PurchaseApproval, browser: String, for _: PairingTarget) -> PurchaseApproval.Outcome { .refused }
    func isHostWindow(for target: PairingTarget) async throws -> Bool { false }
    func changeEncryption(password: String?, deleteOriginal: Int64?, for target: PairingTarget) async throws
        -> EncryptionAnswer
    {
        throw MCPError.notPaired
    }
    func runAsAdmin(_: AdminRun.Form, for _: PairingTarget) -> AdminRun.Answer { .init(outcome: .accepted) }
    var itemRead: @Sendable () throws -> CodeSaves? = { throw MCPError.notPaired }
    var itemReplace: @Sendable (CodeSaves.Replace) throws -> Void = { _ in throw MCPError.notPaired }
    func readVaultItems(for target: PairingTarget) throws -> CodeSaves? { try itemRead() }
    func replaceVaultItems(_ replace: CodeSaves.Replace, for target: PairingTarget) throws { try itemReplace(replace) }
    var codeRead: @Sendable () throws -> CodeSaves? = { throw MCPError.notPaired }
    var codeWrite: @Sendable (CodeSaves.Change) throws -> Void = { _ in throw MCPError.notPaired }
    func readCodeSaves(for target: PairingTarget) throws -> CodeSaves? { try codeRead() }
    func changeCodeSaves(_ change: CodeSaves.Change, for target: PairingTarget) throws { try codeWrite(change) }
    func readOnePasswordStatus() -> VaultOnePassword.Status { Self.noOnePassword }
    func connectOnePassword(_: VaultOnePassword.Connect) -> VaultOnePassword.Status { Self.noOnePassword }
    func disconnectOnePassword() -> VaultOnePassword.Status { Self.noOnePassword }
    func setOnePasswordAutoSignIn(_: VaultOnePassword.AutoSignIn) -> VaultOnePassword.Status { Self.noOnePassword }
    func readRetainedSessions() -> [SiteSignIn.RetainedSession] { [] }
    func revokeRetainedSession(id _: String) -> SiteSignIn.RevokeSessionOutcome { .revoked }
    var hostBackupRead: @Sendable () async throws -> HostBackup = { HostBackup(folders: []) }
    var hostBackupStart: @Sendable (String) async throws -> String = { _ in "made-up" }
    var hostBackupKeySaved: @Sendable (String) async throws -> Void = { _ in }
    func readHostBackup() async throws -> HostBackup { try await hostBackupRead() }
    func startHostBackup(_ folder: String) async throws -> String { try await hostBackupStart(folder) }
    func saidBackupKeyKept(keyId: String) async throws { try await hostBackupKeySaved(keyId) }
    var recoveryKey: @Sendable () async throws -> String? = { nil }
    func askForRecoveryKey() async throws -> String? { try await recoveryKey() }
    func readComputerSignIn() -> ComputerSignInOffer { ComputerSignInOffer(accounts: []) }
    func startComputerSignIn(_: [String: String]) -> ComputerSignInStart { ComputerSignInStart(atComputer: true) }
    func finishComputerSignIn(flow _: String, callback _: String) { /* nothing to answer */  }
    func cancelComputerSignIn(flow _: String) { /* nothing to answer */  }
    func readGoogleAccounts() -> GoogleAccounts { GoogleAccounts(accounts: [], summary: "None yet") }
    func removeGoogleAccount(_: String) { /* nothing to answer */  }
    func makeNewPhoneCode() throws -> NewPhoneCode { throw MCPError.failed("No code here.") }
    func sendTestNotification() -> Bool { true }
    func reportToDeveloper(_: PhoneReport.Submission) {}
    func readActivityOffer() -> ActivityOffer? { nil }
    func confirmActivity(_: ActivityConfirmation?) {}
    func setLiveActivityToken(_: String, askId _: UUID?) {
        // Test double: live activity registration is verified separately.
    }
    func clearLiveActivityTokens() {
        // Test double: live activity clearing is verified separately.
    }
    /// A view of his computer: what `ComputerScreenViewTests` says of it.
    let computer = FakeComputer()
    func viewComputerScreen(_ hear: @escaping @Sendable (ComputerScreen.Heard) -> Void) async throws {
        try await computer.view(hear)
    }
    func readComputerStill() async throws -> ComputerScreen.Still { try await computer.still() }
    var unlockStart: UnlockStartAnswer?
    var unlockFinish: UnlockFinishAnswer?
    private(set) var sealedUnlocks: [Data] = []
    func startUnlock() async throws -> UnlockStartAnswer {
        guard let unlockStart else { throw MCPError.streamDropped }
        return unlockStart
    }
    func finishUnlock(sealed: Data) async throws -> UnlockFinishAnswer {
        sealedUnlocks.append(sealed)
        guard let unlockFinish else { throw MCPError.streamDropped }
        return unlockFinish
    }
    func sendComputerScreenInput(_ batch: ComputerScreen.Batch) async throws { try await computer.take(batch) }
    func readComputerClipboard(view: String) async throws -> ComputerScreen.ClipboardContent {
        try await computer.readClipboard(view: view)
    }
    func writeComputerClipboard(_ write: ComputerScreen.ClipboardWrite) async throws {
        try await computer.writeClipboard(write)
    }
    static var noOnePassword: VaultOnePassword.Status {
        VaultOnePassword.Status(connected: false, opFound: false, opSupported: false)
    }
    /// A push's read falls back to the ordinary thread read.
    var notifiedRead: ThreadRead?
    let reminderAnswers = Mutex<[ReminderAnswer]>([])
    /// What Life says back to each tap, in order; none left: out of reach.
    let reminderReplies = Mutex<[ReminderAnswered]>([])
    let reminderRefusal = Mutex<MCPError?>(nil)
    let ringingRefusal = Mutex<MCPError?>(nil)
    func answerReminder(_ answer: ReminderAnswer, for _: PairingTarget) async throws -> ReminderAnswered {
        reminderAnswers.withLock { $0.append(answer) }
        if let why = reminderRefusal.withLock({ $0 }) { throw why }
        guard let reply = reminderReplies.withLock({ $0.isEmpty ? nil : $0.removeFirst() }) else {
            throw URLError(.cannotConnectToHost)
        }
        return reply
    }
    /// What each `ringing` asked, and Life's plan (nil: out of reach).
    let ringings = Mutex<[PhoneRinging]>([])
    let rings = Mutex<PhoneRings?>(nil)
    func ringing(_ ringing: PhoneRinging, for _: PairingTarget) async throws -> PhoneRings {
        ringings.withLock { $0.append(ringing) }
        if let why = ringingRefusal.withLock({ $0 }) { throw why }
        guard let plan = rings.withLock({ $0 }) else { throw URLError(.cannotConnectToHost) }
        return plan
    }

    func readLifeConversation(pushId _: String, for _: PairingTarget, timeout _: TimeInterval?) async throws
        -> ThreadRead
    {
        if let notifiedRead { return notifiedRead }
        switch try await readLifeConversation(before: nil, beforeId: nil, ifNot: nil) {
        case .value(let read, _): return read
        case .unchanged: return try ThreadRead.parsed(#"{"items":[]}"#)
        }
    }

    func answerRequestForOwner(
        _ answer: AnswerRequest, answerKey: String, for _: PairingTarget,
        onProgress: @escaping @Sendable (Data) -> Void
    ) throws -> String {
        keys.withLock { $0.append(answerKey) }
        requests.withLock { $0.append(answer) }
        return try answers.removeFirst()(onProgress)
    }
}

/// One `read_messaging_chat_page` as asked.
struct ChatPageAsk: Sendable, Equatable {
    var target: ChatPageTarget?
    var before: String?
    var after: String?
    var around: MessageRef?
    var limit: Int?
    var includeHidden = false
}

/// One `read_chat_list` as asked.
/// His filters as Life answers them after `change` to its one default.
func keptFilters(after change: ChatFilterChange) -> [[String: Any]] {
    let ads: [String: Any] = ["id": "cf_ads", "on": true, "words": "Ads, promotions and marketing"]
    return switch change {
    case .add(let words): [ads, ["id": "cf_new", "on": true, "words": words]]
    case .reword(_, let words): [["id": "cf_ads", "on": true, "words": words]]
    case .turn(_, let on): [ads.merging(["on": on]) { $1 }]
    case .remove: []
    }
}

struct ChatListAsk: Sendable, Equatable {
    var archived = false
    var before: String?
    var filter: String?
    var ifNot: String?
    var merged = false
    var sources: [String]?
    var includeHidden = false
}

private let at = Date(timeIntervalSince1970: 1_800_000_000)
private let noPause: @Sendable (Duration) async -> Void = { _ in }

/// Runs one action and gives the state its events add up to, and how many events came.
private func run(_ body: (@escaping LifeActions.Emit) async -> Void) async -> ActionState<ActionProof> {
    let state = Mutex(ActionState<ActionProof>.idle)
    await body { event in state.withLock { $0.apply(event) } }
    return state.withLock { $0 }
}

private func progress(_ text: String) -> Data { Data(text.utf8) }
private let request = AnswerRequest(ref: "dec_000000000001", options: ["send"])

@Test func aSentAnswerSucceedsWithItsStepsAsTheyStreamed() async throws {
    let life = FakeLife()
    let sent = try wireText("life/answer_request_for_owner_sent.json")
    life.answers = [
        { report in
            report(progress(#"{"plan":["recorded","handed","confirmed"],"limitSeconds":45}"#))
            report(progress(#"{"step":"recorded","at":"2026-11-18T10:00:01.000Z"}"#))
            report(progress(#"{"step":"handed","at":"2026-11-18T10:00:02.000Z"}"#))
            return sent
        }
    ]
    let state = await run {
        await LifeActions(api: life) { at }.answer(
            request, key: "tap-1", for: PairedLife(origin: lifeA, generation: 0), emit: $0)
    }
    guard case .succeeded(.answered(let result), let steps) = state else {
        Issue.record("\(state)")
        return
    }
    #expect(result.send?.state == .sent)
    #expect(steps.map(\.id) == ["recorded", "handed", "confirmed"])
    #expect(steps.map { $0.passedAt != nil } == [true, true, false])
}

@Test func hisHandEditGoesAloneAndSucceedsWithTheNewCard() async throws {
    let life = FakeLife()
    life.answers = [{ _ in #"{"kind":"edited","ref":"dec_b"}"# }]
    let edit = AnswerRequest.editing("dec_a", bubbles: [.init(i: 0, text: "See you Friday")])
    let state = await run {
        await LifeActions(api: life).answer(edit, key: "k", for: PairedLife(origin: lifeA, generation: 0), emit: $0)
    }
    guard case .succeeded(.answered(let result), _) = state else {
        Issue.record("\(state)")
        return
    }
    #expect(result.ref == "dec_b")
    let sent = try #require(life.requests.withLock { $0.first })
    #expect(sent.edit?.bubbles == [.init(i: 0, text: "See you Friday")] && sent.options.isEmpty && sent.note == nil)
}

@Test func aNotSentAnswerFailsAndItsNextTapIsAFreshOne() async throws {
    let life = FakeLife()
    let text = try wireText("life/answer_request_for_owner_not_sent.json")
    life.answers = [{ _ in text }]
    let state = await run {
        await LifeActions(api: life).answer(
            request, key: "tap-1", for: PairedLife(origin: lifeA, generation: 0), emit: $0)
    }
    guard case .failed(let failure, _) = state else {
        Issue.record("\(state)")
        return
    }
    #expect(failure.reason.hasPrefix("Not sent: someone wrote"))
    #expect(failure.retry == .allowed)
    // Life decided: the next tap is a new one, so a new key.
    #expect(!failure.isSameTap)
    #expect(!failure.mayHaveHappened)
}

/// Google's refusal carries the account Life named; an unconfirmed send never does, whatever it holds.
@Test func aNotSentGoogleRefusedCarriesItsAccount() async throws {
    func failure(_ state: String) async throws -> ActionFailure? {
        let life = FakeLife()
        let text = try wireText("life/answer_request_for_owner_not_sent.json")
            .replacingOccurrences(of: #""wrote": null"#, with: #""wrote": null, "googleAddress": "ana@example.test""#)
            .replacingOccurrences(of: #""state": "not_sent""#, with: #""state": "\#(state)""#)
        life.answers = [{ _ in text }]
        let ended = await run {
            await LifeActions(api: life).answer(
                request, key: "tap-1", for: PairedLife(origin: lifeA, generation: 0), emit: $0)
        }
        if case .failed(let failure, _) = ended { return failure }
        return nil
    }
    #expect(try await failure("not_sent")?.googleAddress == "ana@example.test")
    let unsure = try #require(try await failure("may_have_gone"))
    #expect(unsure.googleAddress == nil && !unsure.canTryAgain)
}

/// macOS's refusal carries the app Life named; an unconfirmed send never does, whatever it holds.
@Test func aNotSentMacOSRefusedCarriesItsApp() async throws {
    func failure(_ state: String, _ target: String) async throws -> ActionFailure? {
        let life = FakeLife()
        let text = try wireText("life/answer_request_for_owner_not_sent.json")
            .replacingOccurrences(of: #""wrote": null"#, with: #""wrote": null, "automationTarget": "\#(target)""#)
            .replacingOccurrences(of: #""state": "not_sent""#, with: #""state": "\#(state)""#)
        life.answers = [{ _ in text }]
        let ended = await run {
            await LifeActions(api: life).answer(
                request, key: "tap-1", for: PairedLife(origin: lifeA, generation: 0), emit: $0)
        }
        if case .failed(let failure, _) = ended { return failure }
        return nil
    }
    #expect(try await failure("not_sent", "messages")?.automationTarget == .messages)
    #expect(try await failure("not_sent", "mail")?.automationTarget == .mail)
    #expect(try await failure("not_sent", "calendar")?.automationTarget == .unknown)
    let unsure = try #require(try await failure("may_have_gone", "messages"))
    #expect(unsure.automationTarget == nil && !unsure.canTryAgain)
}

@Test func aNotSentBecauseSomeoneWroteCarriesTheMessageLifeNamed() async throws {
    let life = FakeLife()
    let text = try wireText("life/answer_request_for_owner_not_sent.json").replacingOccurrences(
        of: #""wrote": null"#,
        with: #""wrote": {"at": "2026-11-18T09:52:00.000Z", "by": "Kit Moreau", "text": "Can you post it instead?"}"#)
    life.answers = [{ _ in text }]
    let state = await run {
        await LifeActions(api: life).answer(
            request, key: "tap-1", for: PairedLife(origin: lifeA, generation: 0), emit: $0)
    }
    guard case .failed(let failure, _) = state else {
        Issue.record("\(state)")
        return
    }
    #expect(failure.wrote?.by == "Kit Moreau")
    #expect(failure.wrote?.text == "Can you post it instead?")
}

@Test func aSendThatMayHaveGoneIsNeverRetried() async throws {
    let life = FakeLife()
    let text = try wireText("life/answer_request_for_owner_sent.json")
        .replacingOccurrences(of: #""state": "sent""#, with: #""state": "may_have_gone""#)
    life.answers = [{ _ in text }]
    let state = await run {
        await LifeActions(api: life).answer(request, key: "k", for: PairedLife(origin: lifeA, generation: 0), emit: $0)
    }
    guard case .failed(let failure, _) = state else {
        Issue.record("\(state)")
        return
    }
    #expect(failure.retry == .no)
    #expect(failure.mayHaveHappened)
}

@Test func aSendStateThisAppDoesNotKnowIsNeverShownAsSuccess() async throws {
    let life = FakeLife()
    let text = try wireText("life/answer_request_for_owner_sent.json")
        .replacingOccurrences(of: #""state": "sent""#, with: #""state": "a_new_state""#)
    life.answers = [{ _ in text }]
    let state = await run {
        await LifeActions(api: life).answer(request, key: "k", for: PairedLife(origin: lifeA, generation: 0), emit: $0)
    }
    guard case .failed(let failure, _) = state else {
        Issue.record("\(state)")
        return
    }
    #expect(failure.mayHaveHappened)
}

@Test func aDroppedStreamIsRepeatedWithTheSameKeyAndSucceeds() async throws {
    let life = FakeLife()
    let sent = try wireText("life/answer_request_for_owner_sent.json")
    life.answers = [{ _ in throw MCPError.streamDropped }, { _ in throw MCPError.unreachable }, { _ in sent }]
    let state = await run {
        await LifeActions(api: life, pause: noPause).answer(
            request, key: "tap-9", for: PairedLife(origin: lifeA, generation: 0), emit: $0)
    }
    guard case .succeeded(.answered, _) = state else {
        Issue.record("\(state)")
        return
    }
    #expect(life.keys.withLock { $0 } == ["tap-9", "tap-9", "tap-9"])
}

@Test func aDroppedStreamThenUnknownPhoneReadsMayHaveGoneAndFlushKeepsQueued() async throws {
    let life = FakeLife()
    life.answers = [{ _ in throw MCPError.streamDropped }, { _ in throw MCPError.unknownPhone }]
    let state = await run {
        await LifeActions(api: life, pause: noPause).answer(
            request, key: "tap-k01", for: PairedLife(origin: lifeA, generation: 0), emit: $0)
    }
    guard case .failed(let failure, _) = state else {
        Issue.record("Expected failure, got \(state)")
        return
    }
    #expect(life.keys.withLock { $0 } == ["tap-k01", "tap-k01"])
    #expect(failure.isSameTap)
    #expect(DraftDelivery(state) == .mayHaveGone())

    let kept = ReadCache(directory: FileManager.default.temporaryDirectory.appending(path: "k01-flush-\(UUID())"))
    let (cards, queuedKey) = try await MainActor.run {
        let cards = ThreadRequests(cache: kept)
        cards.queue(request, origin: lifeA, clientID: "client-a", at: at)
        let key = try #require(cards.queued.entries.first?.key)
        return (cards, key)
    }
    await cards.flush(origin: lifeA, clientID: "client-a") { _ in
        .failed(ActionFailure(.unknownPhone), steps: [])
    }
    let (isQueued, keys) = await MainActor.run {
        (cards.isQueued(request.ref), cards.queued.entries.map(\.key))
    }
    #expect(isQueued)
    #expect(keys == [queuedKey])
}

// 19 Nov 2026: a send went out, the phone showed it failed, and the second tap was refused.
@Test func aRepeatOfAnAnsweredCardGetsItsStoredSentResultAsASuccess() async throws {
    let life = FakeLife()
    let sent = try wireText("life/answer_request_for_owner_sent.json")
    life.answers = [{ _ in throw MCPError.streamDropped }, { _ in sent }]
    let state = await run {
        await LifeActions(api: life, pause: noPause).answer(
            request, key: "tap-1", for: PairedLife(origin: lifeA, generation: 0), emit: $0)
    }
    guard case .succeeded(.answered(let result), _) = state else {
        Issue.record("\(state)")
        return
    }
    #expect(result.send?.state == .sent)
}

@Test func aDroppedStreamThenSuccessShowsAConnectionRetryStepAndKeepsTheKey() async throws {
    let life = FakeLife()
    let sent = try wireText("life/answer_request_for_owner_sent.json")
    life.answers = [{ _ in throw MCPError.streamDropped }, { _ in sent }]
    let state = await run {
        await LifeActions(api: life, pause: noPause).answer(
            request, key: "tap-5", for: PairedLife(origin: lifeA, generation: 0), emit: $0)
    }
    let retry = state.steps.first { $0.id == "connection_retry" }
    #expect(retry?.passedAt != nil)
    #expect(retry?.detail["try"] == "2")
    #expect(retry?.detail["of"] == "3")
    #expect(life.keys.withLock { $0 } == ["tap-5", "tap-5"])
}

@Test func aMacThatStaysUnreachableFailsAsTheSameTapToTryAgain() async {
    let life = FakeLife()
    life.answers = Array(repeating: { _ in throw MCPError.unreachable }, count: 3)
    let state = await run {
        await LifeActions(api: life, pause: noPause).answer(
            request, key: "k", for: PairedLife(origin: lifeA, generation: 0), emit: $0)
    }
    guard case .failed(let failure, _) = state else {
        Issue.record("\(state)")
        return
    }
    #expect(failure.retry == .allowed)
    #expect(failure.isSameTap)
    #expect(life.keys.withLock { $0.count } == 3)
}

/// The refusal is of the repeat: the try cut off before it may have run, whatever came between. Any answer on this path
/// says so (a send, a plain yes), and none is offered again. A try that never reached Life leaves the refusal its word.
@Test(arguments: ["send", "yes"]) func aRefusalAfterATryThatWasCutOffDoesNotSayNothingWent(option: String) async {
    func ended(_ errors: [MCPError]) async -> ActionState<ActionProof> {
        let life = FakeLife()
        life.answers = errors.map { error in { _ in throw error } }
        return await run {
            await LifeActions(api: life, pause: noPause).answer(
                AnswerRequest(ref: "dec_1", options: [option]), key: "k",
                for: PairedLife(origin: lifeA, generation: 0), emit: $0)
        }
    }
    for refusal in [MCPError.refused("Not done: it is no longer open."), .notPaired] {
        for cut in [[MCPError.streamDropped], [.streamDropped, .unreachable]] {
            let state = await ended(cut + [refusal])
            guard case .failed(let failure, _) = state else {
                Issue.record("\(state)")
                continue
            }
            #expect(failure.reason == refusal.reason && failure.mayHaveHappened && !failure.canTryAgain)
            #expect(DraftDelivery(state) == .mayHaveGone())
        }
        #expect(DraftDelivery(await ended([.unreachable, refusal])) == .notSent)
    }
    // Cut off, then out of reach to the end: the cut try is still what he is told.
    guard case .failed(let failure, _) = await ended([.streamDropped, .unreachable, .unreachable]) else {
        Issue.record("It ended without a failure")
        return
    }
    #expect(failure.kind == "dropped" && failure.isSameTap)
}

@Test func whatLifeRefusesIsFinalAndNotRepeated() async {
    let life = FakeLife()
    life.answers = [{ _ in throw MCPError.refused("Not done: no open check dec_x.") }]
    let state = await run {
        await LifeActions(api: life, pause: noPause).answer(
            request, key: "k", for: PairedLife(origin: lifeA, generation: 0), emit: $0)
    }
    guard case .failed(let failure, _) = state else {
        Issue.record("\(state)")
        return
    }
    #expect(failure.retry == .no)
    #expect(failure.reason == "Not done: no open check dec_x.")
    #expect(life.keys.withLock { $0.count } == 1)
}

// MARK: Agents

@Test func anEditIsOneStep() async {
    let life = FakeLife()
    let state = await run { emit in
        await LifeActions(api: life) { at }.record(emit: emit) { _ in "Done: memory." }
    }
    guard case .succeeded(.recorded, let steps) = state else {
        Issue.record("\(state)")
        return
    }
    #expect(steps.map(\.id) == ["recorded"])
    let refused = await run { emit in
        await LifeActions(api: life).record(emit: emit) { _ in throw MCPError.refused("no") }
    }
    guard case .failed(let failure, _) = refused else {
        Issue.record("\(refused)")
        return
    }
    #expect(failure.step == "recorded")
    #expect(failure.retry == .no)
}

@Test func anEditToAnOlderServerThatSendsNoPlanStillShowsItsRecordedStep() async {
    let state = await run { emit in
        await LifeActions(api: FakeLife()) { at }.record(emit: emit) { _ in "ok" }
    }
    #expect(state.steps.map(\.id) == ["recorded"])
}

/// The real client under the answer runner, over a stub that answers `reply`; how many requests it saw, and the end.
private func answered(_ reply: @escaping @Sendable () -> Reply) async -> (Int, ActionState<ActionProof>) {
    let host = newHost()
    let calls = Mutex(0)
    let session = Stub.session(host: host) { _ in
        calls.withLock { $0 += 1 }
        return reply()
    }
    let life = LifeSession(
        store: MemoryStore(credentials(host: host)), oauth: LifeOAuth(session: session) { epoch }
    ) { epoch }
    let api = MCPLifeAPI(client: MCPClient(session: life, urlSession: session))
    let actions = LifeActions(api: api, pause: noPause)
    let state = await run {
        await actions.answer(
            request, key: "tap-1", for: PairedLife(origin: testURL("https://\(host)"), generation: 0), emit: $0)
    }
    return (calls.withLock { $0 }, state)
}

@Test func anAnswerThatTimesOutMayHaveGoneAndIsNeverRepeated() async {
    let progress =
        #"data: {"jsonrpc":"2.0","method":"notifications/progress","params":{"progressToken":"x","progress":1,"message":"{}"}}"#
        + "\n\n"
    // No answer before the headers, and none after progress.
    for reply in [Reply(failure: .timedOut), Reply.stream(progress, failure: .timedOut)] {
        let (calls, state) = await answered { reply }
        #expect(calls == 1)
        guard case .failed(let failure, _) = state else { Issue.record("not failed: \(state)"); continue }
        #expect(failure.mayHaveHappened && failure.isSameTap && !failure.canTryAgain)
        #expect(failure.kind == "timedOut")
    }
}

@Test func anAnswerWithNoInternetEndsAtTheFirstTry() async {
    let (calls, state) = await answered { Reply(failure: .notConnectedToInternet) }
    #expect(calls == 1)
    guard case .failed(let failure, _) = state else { Issue.record("not failed"); return }
    #expect(failure.kind == "offline" && !failure.mayHaveHappened)
}

/// Life A on `a`, which drops every call after re-pairing the phone with Life B on `b`, as a pairing done while an
/// answer was on its way; `b` records whether anything reached it.
private func repairedDuringTheCall() -> (actions: LifeActions, a: URL, reachedB: @Sendable () -> Bool) {
    let (a, b) = (newHost(), newHost())
    let store = MemoryStore(credentials(host: a))
    let reached = Mutex(false)
    _ = Stub.session(host: b) { _ in
        reached.withLock { $0 = true }
        return .json(resultMessage(#"{"ref":"name:alex"}"#))
    }
    let session = Stub.session(host: a) { _ in
        store.save(credentials(host: b, access: "access-b"))
        return .stream(failure: .networkConnectionLost)
    }
    let life = LifeSession(store: store, oauth: LifeOAuth(session: session) { epoch }) { epoch }
    let api = MCPLifeAPI(client: MCPClient(session: life, urlSession: session))
    let pause: @Sendable (Duration) async -> Void = { _ in }
    return (LifeActions(api: api, pause: pause), testURL("https://\(a)"), { reached.withLock { $0 } })
}

/// An answer decided for Life A, its connection dropped while the phone was paired with Life B: its repeats go to A or
/// nowhere, a one-tap answer and a draft's Send alike, and it ends refused, never sent to B.
@Test(arguments: [["dismiss"], ["send"]]) func aRepeatAfterARepairingNeverReachesTheNewLife(options: [String]) async {
    let (actions, a, reachedB) = repairedDuringTheCall()
    let state = await run {
        await actions.answer(
            AnswerRequest(ref: "name:alex", options: options), key: "tap-1", for: PairedLife(origin: a, generation: 0),
            emit: $0)
    }
    // It was repeated, and the repeat was refused before leaving the phone.
    #expect(state.steps.contains { $0.id == "connection_retry" })
    #expect(!reachedB())
    guard case .failed = state else {
        Issue.record("expected a refusal, got \(state)")
        return
    }
}

@Test func aQueueHoldsOneAnswerPerAskInOrderAndAReplacementTakesItsPlace() {
    var queue = QueuedAnswers()
    queue.add(AnswerRequest(ref: "a", options: ["send"]), key: "k1", origin: lifeA, clientID: "client-a", at: at)
    queue.add(AnswerRequest(ref: "b", options: ["send"]), key: "k2", origin: lifeA, clientID: "client-a", at: at)
    queue.add(AnswerRequest(ref: "a", options: ["later"]), key: "k3", origin: lifeA, clientID: "client-a", at: at)
    #expect(queue.entries.map(\.request.ref) == ["b", "a"])
    #expect(queue.entries.map(\.key) == ["k2", "k3"])
    #expect(queue.entries.last?.request.options == ["later"])
    queue.remove("b")
    #expect(queue.holds("a") && !queue.holds("b"))
}

@Test func aQueueReplayedAfterACrashSendsEachAnswerOnceWithItsOwnKey() async throws {
    var queue = QueuedAnswers()
    queue.add(AnswerRequest(ref: "a", options: ["send"]), key: "k1", origin: lifeA, clientID: "client-a", at: at)
    queue.add(AnswerRequest(ref: "b", options: ["done"]), key: "k2", origin: lifeA, clientID: "client-a", at: at)
    // Kept on disk and read back, as a crash leaves it.
    var kept = try JSONDecoder().decode(QueuedAnswers.self, from: JSONEncoder().encode(queue))
    let life = FakeLife()
    life.answers = [{ _ in "{}" }, { _ in "{}" }]
    let actions = LifeActions(api: life) { at }
    for entry in kept.entries {
        _ = await run {
            await actions.answer(
                entry.request, key: entry.key,
                for: PairedLife(origin: entry.origin, clientID: entry.clientID, generation: 0), emit: $0
            )
        }
        kept.remove(entry.request.ref)
    }
    #expect(life.keys.withLock { $0 } == ["k1", "k2"])
    #expect(kept.entries.isEmpty)
}

@Test func undoIsAnAnswerWithNoOptionsAndSaysWhatItDoesOnlyWhenLifeGivesALine() throws {
    let undo = AnswerRequest.undoing("dec_1")
    #expect(undo.isUndo && undo.options.isEmpty && undo.ref == "dec_1")
    let sent = try JSONSerialization.jsonObject(with: JSONEncoder().encode(undo)) as? [String: Any]
    #expect(sent?["undo"] as? Bool == true)
    func ask(_ undo: String) throws -> RequestThreadItem {
        try JSONDecoder().decode(
            RequestThreadItem.self,
            from: Data(
                #"{"ref":"dec_1","state":"settled","isOpen":false,"requestForOwner":{"title":"T","question":"Q","undo":\#(undo)}}"#
                    .utf8))
    }
    #expect(try ask(#"{"line":"It will be deleted"}"#).undoLine == "It will be deleted")
    #expect(try ask("null").undoLine == nil)
}

@Test func theThreadReadKeepsItsAsksAndItsVersionAndSkipsWhatItDoesNotKnow() throws {
    let fixture = try ThreadRead.parsed(wireText("life/read_life_conversation.json"))
    #expect(fixture.version != nil && fixture.cards.isEmpty)
    let page = try ThreadRead.parsed(
        #"""
        {"earlier":"2026-11-20","version":"v1","items":[
         {"kind":"entry","id":"e1","at":"2026-11-21T10:00:00Z","words":"hi"},
         {"kind":"ask","ref":"dec_1","at":"2026-11-21T10:00:00Z","state":"later","isOpen":true,"later":"2026-11-22T10:00:00Z",
          "requestForOwner":{"title":"T","question":"Q","undo":null}},
         {"kind":"ask","ref":"dec_2","state":"from_the_future","isOpen":false,"requestForOwner":{"title":"U"}},
         {"kind":"future"}]}
        """#)
    #expect(page.cards.map(\.ref) == ["dec_1", "dec_2"])
    #expect(page.cards[0].state == .later && page.cards[0].later != nil && !page.cards[0].isAnswerable)
    #expect(page.cards[1].state == .unknown)
    #expect(page.earlier == "2026-11-20" && page.version == "v1")
}

// The badge: an agent's question and broken setup, still open. A step of his and a settled card never count.
@Test func whatWaitsOnHimIsWhatLifeSaysAndStillOpen() throws {
    func card(_ ref: String, _ group: String, waits: Bool, state: String = "needs_you") -> String {
        #"{"kind":"ask","ref":"\#(ref)","state":"\#(state)","isOpen":\#(state != "settled"),"requestForOwner":{"ref":"\#(ref)","cardVersion":"0000000000000000","isWaitingOnOwner":\#(waits),"group":"\#(group)","title":"T","question":"Q","asker":"Life","options":[],"clips":[],"likelyPeople":[],"links":[]}}"#
    }
    let cards = [
        card("fix:signed-out/chat", "fix", waits: true), card("dec_1", "agent question", waits: true, state: "settled"),
        card("dec_2", "agent question", waits: true), card("move:m1", "your move", waits: false),
    ]
    let page = try ThreadRead.parsed(#"{"items":[\#(cards.joined(separator: ","))]}"#)
    #expect(page.waiting.map(\.ref) == ["fix:signed-out/chat", "dec_2"])
    // What doesn't count is still there to open.
    #expect(page.ask("move:m1")?.requestForOwner?.group == .yourMove)
}

/// Case `bubble-run-stop-retries-remainder`: a run stopped after bubble 1 of 3 with its remainder is 1 sent and the rest
/// Not sent, and Try again is offered (`ChatSendsTests`: on the remainder alone); with no remainder it may have gone and nothing is offered again.
@Test func bubbleRunStopRetriesRemainder() async throws {
    let life = FakeLife()
    let text = try wireText("life/answer_request_for_owner_stopped.json")
    life.answers = [{ _ in text }]
    let state = await run {
        await LifeActions(api: life).answer(request, key: "k", for: PairedLife(origin: lifeA, generation: 0), emit: $0)
    }
    guard case .failed(let failure, _) = state else {
        Issue.record("\(state)")
        return
    }
    let remainder = try #require(failure.stopped?.remainder)
    #expect(DraftDelivery(state) == .partlySent(sent: 1, of: 3))
    #expect(failure.reason == "1 of 3 sent. Mai Tran wrote since.")
    #expect(!DraftDelivery(state).isDrafted(bubble: 0) && DraftDelivery(state).isDrafted(bubble: 1))
    #expect(failure.canTryAgain)

    let unsure = text.replacingOccurrences(of: #""remainder": "\#(remainder)""#, with: #""remainder": null"#)
    #expect(unsure != text)
    life.answers = [{ _ in unsure }]
    let gone = await run {
        await LifeActions(api: life).answer(request, key: "k2", for: PairedLife(origin: lifeA, generation: 0), emit: $0)
    }
    guard case .failed(let mayHave, _) = gone else {
        Issue.record("\(gone)")
        return
    }
    #expect(DraftDelivery(gone) == .mayHaveGone(confirmed: 1))
    #expect(!DraftDelivery(gone).isDrafted(bubble: 0) && DraftDelivery(gone).isDrafted(bubble: 1))
    #expect(!mayHave.canTryAgain)
}

/// A run's `confirmed` of a bubble before its last is never `sent`: only the last bubble's is. Bubbles turn solid one
/// by one only when confirmed; handed over but not confirmed stays dashed.
@Test func aRunIsSentOnlyOnceItsLastBubbleIsConfirmed() {
    let at = Date(timeIntervalSince1970: 0)
    var state = ActionState<ActionProof>.running(steps: [], limit: nil)
    state.apply(.passed("handed", at: at, detail: [:]))
    #expect(DraftDelivery(state) == .handed(bubbles: 1, confirmed: 0))
    #expect(DraftDelivery(state).isDrafted(bubble: 0))
    state.apply(.passed("confirmed", at: at.addingTimeInterval(1), detail: ["part": "1", "of": "3"]))
    let first = DraftDelivery(state)
    #expect(first == .handed(bubbles: 1, confirmed: 1))
    #expect(!first.isDrafted(bubble: 0) && first.isDrafted(bubble: 1) && first.isDrafted(bubble: 2))
    state.apply(.passed("handed", at: at.addingTimeInterval(2), detail: [:]))
    #expect(
        DraftDelivery(state) == .handed(bubbles: 2, confirmed: 1) && DraftDelivery(state).isDrafted(bubble: 1)
            && DraftDelivery(state).isDrafted(bubble: 2))
    state.apply(.passed("confirmed", at: at.addingTimeInterval(3), detail: ["part": "3", "of": "3"]))
    #expect(DraftDelivery(state) == .sent)
}

@Test func undoingOneSkipKeepsTheOthers() async throws {
    let life = FakeLife()
    _ = try await life.changeSkippedSetupStep("power", isSkipped: true)
    _ = try await life.changeSkippedSetupStep("reach", isSkipped: true)
    // The first one's Undo, tapped after the second skip.
    _ = try await life.changeSkippedSetupStep("power", isSkipped: false)
    #expect(try await life.readSkippedSetupSteps() == .list([.string("reach")]))
}

@Test func retainedSessionsAndRevokeWireFormatMatchServer() throws {
    let sessionsJSON = Data(
        """
        {"sessions":[{"id":"prof_0123456789abcdef01234567","origin":"https://www.example.com","account":"ines@example.com","createdAt":"2026-12-30T00:00:00Z","lastUsedAt":"2026-12-30T01:00:00Z","state":"active","createdByRef":"dec_1"}]}
        """.utf8)
    let listed = try JSONDecoder.json().decode(SiteSignIn.RetainedSessionsAnswer.self, from: sessionsJSON)
    #expect(listed.sessions.count == 1)
    #expect(listed.sessions[0].siteLabel == "example.com")
    #expect(listed.sessions[0].host == "www.example.com")
    let revoked = try JSONDecoder.json().decode(
        SiteSignIn.RevokeSessionAnswer.self, from: Data(#"{"outcome":"revoked"}"#.utf8))
    #expect(revoked.outcome == .revoked)
    let pending = try JSONDecoder.json().decode(
        SiteSignIn.RevokeSessionAnswer.self, from: Data(#"{"outcome":"pending"}"#.utf8))
    #expect(pending.outcome == .pending)
    let future = try JSONDecoder.json().decode(
        SiteSignIn.RevokeSessionAnswer.self, from: Data(#"{"outcome":"future_state"}"#.utf8))
    #expect(future.outcome == .unknown)
}
