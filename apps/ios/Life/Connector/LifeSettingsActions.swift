import Foundation
import LifeActions
import LifeNavigation
import LifeReadState
import LifeTransport
import LifeWire
import MacLink
import Observation

/// Settings, instruction, and profile writes exposed to views without observing `LifeStore`.
/// Owned by `LifeStore` and injected beside it (`View.stores(in:)`), so settings screens and rows
/// never take the whole store just to refresh or save a setting, instruction, or profile entry.
@MainActor @Observable
internal final class LifeSettingsActions {
    @ObservationIgnored private weak var life: LifeStore?

    internal init(life: LifeStore) {
        self.life = life
    }

    deinit {}

    func readActivityOffer() async throws -> ActivityOffer? {
        try await life?.api.readActivityOffer()
    }

    func confirmActivity(_ code: ActivityConfirmation) async throws {
        guard let life else { throw URLError(.cancelled) }
        try await life.api.confirmActivity(code)
        guard !Task.isCancelled else { return }
        Task { await life.sendLiveActivityTokens() }
    }

    internal func refreshSettings() async {
        await life?.refreshSettings()
    }

    internal func readSetting(_ key: String) async throws -> Setting? {
        guard let life else { throw URLError(.cancelled) }
        return try await life.api.readSetting(key)
    }

    internal func refreshLiveVoice() async {
        await life?.liveVoice.refresh()
    }

    internal func changeLiveVoiceKey(_ key: String?, of provider: String) async throws {
        guard let life else { throw URLError(.cancelled) }
        try await life.liveVoice.changeKey(key, of: provider)
    }

    internal func refreshNetworks() async {
        await life?.refreshNetworks()
    }

    internal func rereadSettings() async -> Bool {
        await life?.rereadSettings() ?? false
    }

    internal func changeSetting(
        _ setting: Setting, to value: SettingValue, confirmed: Bool, acceptsRetention: String? = nil,
        under: String? = nil
    ) async -> SettingSave {
        await life?.changeSetting(
            setting, to: value, confirmed: confirmed, acceptsRetention: acceptsRetention, under: under)
            ?? .refused(SettingSaves.unread)
    }

    internal func changeSetting(
        _ setting: Setting, confirmed: Bool, acceptsRetention: String? = nil,
        by change: (SettingValue) -> SettingValue
    ) async -> SettingSave {
        await life?.changeSetting(setting, confirmed: confirmed, acceptsRetention: acceptsRetention, by: change)
            ?? .refused(SettingSaves.unread)
    }

    internal func changeSettings(_ changes: [SettingChangeRequest.Change], under key: String) async -> SettingSave {
        await life?.changeSettings(changes, under: key) ?? .refused(SettingSaves.unread)
    }

    internal func changeSound(_ sound: String?, of place: SoundPlace) async -> SettingSave {
        await life?.changeSound(sound, of: place) ?? .refused(SettingSaves.unread)
    }

    /// A notification sound's audio, to hear it; empty when it can't be had.
    internal func soundAudio(_ id: String) async -> Data {
        guard let life, let target = life.pairedTarget else { return Data() }
        return await AppGroup.notificationSounds.audio(of: id, from: life.api, for: target) ?? Data()
    }

    internal func openMacSetupStep(_ step: String) async -> String? {
        await life?.openMacSetupStep(step)
    }

    internal func changeDirectoryEntry(_ change: DirectoryEntryChange) async -> String? {
        await life?.changeDirectoryEntry(change)
    }

    internal func refreshInstructions() async {
        await life?.refreshInstructions()
    }

    internal func rereadInstructions() async -> Bool {
        await life?.rereadInstructions() ?? false
    }

    internal func applyOwnerInstruction(_ request: InstructionRequest) async -> String? {
        await life?.applyOwnerInstruction(request)
    }

    internal func deleteInstruction(_ id: String, said: String) async -> String? {
        await life?.deleteInstruction(id, said: said)
    }

    internal func turnOnScreenOnPhone() async -> String? {
        await life?.turnOnScreenOnPhone()
    }

    internal func removeMessagingNetwork(_ network: String) async throws -> NetworkRemoveReply {
        guard let life else { throw URLError(.cancelled) }
        return try await life.removeMessagingNetwork(network)
    }

    internal func readGoogleAccounts() async throws -> GoogleAccounts {
        guard let life else { throw URLError(.cancelled) }
        return try await life.readGoogleAccounts()
    }

    internal func removeGoogleAccount(_ address: String) async throws {
        guard let life else { throw URLError(.cancelled) }
        try await life.removeGoogleAccount(address)
    }

    internal func estimateHistory(from: String) async throws -> HistoryEstimate {
        guard let life else { throw URLError(.cancelled) }
        return try await life.estimateHistory(from: from)
    }

    internal func unlockState(for view: SettingsView?) -> UnlockState {
        life?.vault.unlockStatus(view) ?? .unknown
    }

    internal var unlockPhase: UnlockStore.Phase {
        life?.unlock.phase ?? .idle
    }

    internal func unlockHostOutcome() async -> HostUnlockOutcome {
        await life?.unlockHostOutcome() ?? .cancelled
    }

    internal func refreshPeople() async {
        await life?.refreshPeople()
    }

    internal func refreshConnectedLives(peer: String? = nil) async {
        await life?.refreshConnectedLives(peer: peer)
    }

    internal func changeConnectedLife(_ change: ConnectedLifeChange) async -> String? {
        await life?.changeConnectedLife(change)
    }

    internal func inviteLife(_ change: ConnectedLifeChange) async -> (invite: ConnectedLifeInvite?, failure: String?) {
        await life?.inviteLife(change) ?? (nil, nil)
    }

    internal func reportingInvitation() async -> String? {
        guard let life, let client = life.pairedClientID, await life.rereadSettings(),
            life.pairedClientID == client, life.settings.value?.canInviteReporting == true
        else { return nil }
        return client
    }

    internal func setReporting(client: String, usage: Bool, errors: Bool) async -> Bool {
        guard let life, life.pairedClientID == client else { return false }
        return await life.setReporting(usage: usage, errors: errors)
    }

    // MARK: Vault

    internal var vaultAdditions: Int { life?.vault.additions ?? 0 }
    internal var pairedComputer: String? { life?.pairedComputer }
    internal var pairedLife: PairedLife? { life?.pairedLife }
    internal var savedLogins: SavedLogins? { life?.vault.savedLogins }
    internal var savedCards: SavedCards? { life?.vault.savedCards }
    internal var vaultAPI: (any LifeAPI)? { life?.api }
    internal var now: Date { life?.now() ?? Date() }

    internal func noteVaultChanged() {
        life?.vault.additions += 1
    }

    internal func forgetComputerPassword(for link: String) -> Bool {
        guard let life, life.pairedComputer == link else { return false }
        return life.unlock.forget(for: link)
    }

    internal func revokeRetainedSession(id: String) async throws -> SiteSignIn.RevokeSessionOutcome {
        guard let life else { throw MCPError.cancelled }
        return try await life.revokeRetainedSession(id: id)
    }

    internal func readOnePasswordStatus() async throws -> VaultOnePassword.Status {
        guard let life else { throw MCPError.cancelled }
        return try await life.readOnePasswordStatus()
    }

    internal func connectOnePassword(token: String) async throws -> VaultOnePassword.Status {
        guard let life else { throw MCPError.cancelled }
        return try await life.connectOnePassword(token: token)
    }

    internal func setOnePasswordAutoSignIn(_ enabled: Bool) async throws -> VaultOnePassword.Status {
        guard let life else { throw MCPError.cancelled }
        return try await life.setOnePasswordAutoSignIn(enabled)
    }

    internal func disconnectOnePassword() async throws -> VaultOnePassword.Status {
        guard let life else { throw MCPError.cancelled }
        return try await life.disconnectOnePassword()
    }
}
