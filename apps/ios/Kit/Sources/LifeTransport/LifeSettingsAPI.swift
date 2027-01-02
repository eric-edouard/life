import Foundation
import LifeWire

/// Settings, directory, integrations, agents, instructions, AI accounts, host overview and admin endpoints.
public protocol LifeSettingsAPI: Sendable {
    func readDesignCatalog(ifNot: String?) async throws -> VersionedReadResponse<DesignCatalog>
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
    /// His settings (`read_settings`), as `SettingsView`.
    func readSettings(ifNot: String?) async throws -> VersionedReadResponse<SettingsView>
    /// One setting read alone: what Life checks only when asked for it (`destinationAccess`) comes with it.
    func readSetting(_ key: String) async throws -> Setting?
    /// What Life asked or told him yesterday: `read_settings` gives it with its notifications section alone.
    func readYesterdayNotifications() async throws -> YesterdayNotifications?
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
    func changeRegisteredAgent(_ change: AgentSettingChange) async throws -> String
    func estimateHistory(from: String) async throws -> HistoryEstimate
    /// This install's App Attest proof for its Mac's web address, or nil to ask what to prove (`POST /web-address/proof`),
    /// bound to `target`.
    func webAddressProof(_ proof: WebAddressProof.Proof?, for target: PairingTarget) async throws
        -> WebAddressProof.Answer
    func isHostWindow(for target: PairingTarget) async throws -> Bool
    func changeEncryption(password: String?, deleteOriginal: Int64?, for target: PairingTarget) async throws
        -> EncryptionAnswer
    func runAsAdmin(_ form: AdminRun.Form, for target: PairingTarget) async throws -> AdminRun.Answer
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
    /// One onboarding or pendant pairing step for Life's developer (`POST /reporting/phone`).
    func reportToDeveloper(_ report: PhoneReport.Submission) async throws
}
