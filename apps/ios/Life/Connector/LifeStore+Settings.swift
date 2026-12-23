import FieldDictation
import LifeNavigation
import LifeReadState
import LocalAuthentication
import LifeTransport
import LifeUI
import LifeWire

// His taps on Settings: a setting through `change_setting`, an instruction through `apply_owner_instruction` or
// `delete_from_memory`, a Mac step, a paired app, a thread basic, his directory, his agents. Each read again after, so
// the screen shows what Life holds; a failure is Life's reason in words.
extension LifeStore {
    /// His pick of `setting`'s whole value (null: its default), `confirmed` once he said "Are you sure?". A pick passed
    /// by a newer one while it waited is not sent, and says so.
    func changeSetting(_ setting: Setting, to value: SettingValue, confirmed: Bool) async -> SettingSave {
        PhoneDictationMode.applyOwnerSelection(
            settingKey: setting.key, value: value,
            lifeOrigin: pairedOrigin?.absoluteString, lifeClientID: pairedClientID)
        return await settingSaves.pick(setting.key) { await sendSetting(setting.key, value, confirmed: confirmed) }
    }

    /// "Screen on your phone", from where its screen would be: nil once it is on, else why not.
    func turnOnScreenOnPhone() async -> String? {
        if settings.value == nil { await refreshSettings() }
        guard let setting = settings.value?.setting(SettingsMap.screenOnPhone) else {
            return "Your computer didn’t answer. Try again."
        }
        return await changeSetting(setting, to: .bool(true), confirmed: false).refusal
    }

    /// His change of one part of a value that holds several (a source, a kind's words, an account's start): `change`
    /// turns what Life holds when it is sent into what it should hold, so two quick ones never undo each other.
    func changeSetting(
        _ setting: Setting, confirmed: Bool, by change: (SettingValue) -> SettingValue
    ) async -> SettingSave {
        await settingSaves.change(
            setting.key,
            read: {
                guard await rereadSettings(), let held = settings.value?.setting(setting.key), !held.isUnavailable
                else { return nil }
                return held.value
            }, by: change, send: { await sendSetting(setting.key, $0, confirmed: confirmed) })
    }

    private func sendSetting(_ key: String, _ value: SettingValue, confirmed: Bool) async -> String? {
        await write({
            try await $0.changeSetting(SettingChangeRequest(key: key, value: value, confirmed: confirmed))
        }) {
            await self.refreshSettings()
        }
    }

    /// His automation level, or the Undo of an earlier one: what stands now and what puts it back, or Life's reason.
    func changeAutomation(_ request: SettingChangeRequest) async -> (change: AutomationChange?, failure: String?) {
        if let why = whyOutOfReach { return (nil, why) }
        do {
            let change = try AutomationChange.parsed(try await api.changeSetting(request))
            await refreshSettings()
            return (change, nil)
        } catch {
            await refreshSettings()
            return (nil, MCPError.of(error).reason)
        }
    }

    /// Yesterday's notifications, for the picture on Interruptions; nil when Life has none or can't be reached.
    func readYesterday() async -> YesterdayNotifications? {
        guard whyOutOfReach == nil else { return nil }
        return await picture { try await self.api.readYesterdayNotifications() }
    }

    /// What is left on each AI account Life runs on; nil when it can't be read.
    func readAccountShares() async -> [AccountShare]? {
        guard whyOutOfReach == nil else { return nil }
        async let spending = readSpending()
        guard let overview = await picture({ try await self.api.readAIAccounts() }) else { return nil }
        return AccountShare.of(overview, spending: await spending, choices: agentChoices)
    }

    /// What T3 lists for his agents to run on, each account's models and efforts.
    var agentChoices: [Setting.Choice] { settings.value?.setting(SettingsMap.agentAI)?.choices ?? [] }

    /// What Life costs in the month that starts at `month` (nil: this one); nil when it can't be read.
    func readSpending(of month: Date? = nil) async -> ModelSpending? {
        guard whyOutOfReach == nil else { return nil }
        return await picture { try await self.api.readModelSpending(month: month.map { AIMonth.key($0) }) }
    }

    /// Life's own use in the four months before this one.
    func readEarlierAIMonths(now: Date) async -> [AIMonth] {
        guard let current = Calendar.current.dateInterval(of: .month, for: now)?.start else { return [] }
        var months: [AIMonth] = []
        for back in 1...4 {
            guard let start = Calendar.current.date(byAdding: .month, value: -back, to: current) else { continue }
            months.append(AIMonth(start: start, spending: await readSpending(of: start)))
        }
        return months
    }

    /// His act on one AI account, after "Are you sure?", with the account as he saw it. Sent once, one at a time, and
    /// never again by itself; the accounts are read again whatever came of it.
    func actOnAIAccount(_ act: AIAccountAct, on account: AccountPlanUsage) async -> AIAccountActResult {
        if let why = whyOutOfReach { return .failed(why) }
        guard !isActingOnAIAccount else { return .failed("Life is still working on your last tap.") }
        let request: AIAccountChangeRequest? =
            switch act {
            case .allowUsageAccess: .allowUsageAccess(to: account)
            case .useSavedReset(let creditId): .useSavedReset(of: account, creditId: creditId)
            }
        guard let request else { return .failed("This account has no saved reset left.") }
        isActingOnAIAccount = true
        defer { isActingOnAIAccount = false }
        let result: AIAccountActResult
        do {
            let answer = try await api.changeAIAccount(request)
            result = answer.result == .done ? .done : .unsure(answer.note ?? request.unsure.note ?? "")
        } catch {
            result = .failed(MCPError.of(error).reason)
        }
        await refreshSettings()
        return result
    }

    /// A picture's own read: when it fails the picture says it doesn't know, and the page's settings still work.
    private func picture<Fact: Sendable>(_ read: @Sendable @MainActor () async throws -> Fact?) async -> Fact? {
        do { return try await read() } catch { return nil }
    }

    func enableHeyLife() async -> String? {
        await write({ try await $0.changeSetting(.enableHeyLife) }) { await self.refreshSettings() }
    }

    /// The phone's own picks Life doesn't hold yet (`SettingsView.phoneChanges`), written up together. Nil when done or
    /// there was nothing to write, else why not.
    func changePhoneSettings(to local: PhoneSettingValues, onlyUnset: Bool) async -> String? {
        if settings.value == nil { await refreshSettings() }
        guard let changes = settings.value?.phoneChanges(to: local, onlyUnset: onlyUnset), !changes.isEmpty else {
            return nil
        }
        return await write({ try await $0.changeSetting(SettingChangeRequest(changes: changes)) }) {
            await self.refreshSettings()
        }
    }

    /// His switch over developer reporting on the onboarding's last step, the line beside it his disclosure: both
    /// standing `reporting.*` switches at once. Nil when done or nothing to change, else why not.
    func setReporting(_ isOn: Bool) async -> String? {
        if settings.value == nil { await refreshSettings() }
        guard let changes = settings.value?.reportingChanges(isOn: isOn), !changes.isEmpty else { return nil }
        return await write({ try await $0.changeSetting(SettingChangeRequest(changes: changes, confirmed: true)) }) {
            await self.refreshSettings()
        }
    }

    /// His instruction from the screen. Nil when done, else why not.
    func applyOwnerInstruction(_ request: InstructionRequest) async -> String? {
        await write({ try await $0.applyOwnerInstruction(request) }) { await self.refreshInstructions() }
    }

    /// His Delete of an instruction, `said` the line's own words. Nil when done, else why not.
    func deleteInstruction(_ id: String, said: String) async -> String? {
        await write({ try await $0.deleteInstruction(id, said: said) }) { await self.refreshInstructions() }
    }

    /// His tap on a Mac step: it opens on his Mac, and reads `waiting` until it changes.
    func openMacSetupStep(_ step: String) async -> String? {
        await write({ try await $0.openMacSetupStep(step) }) { await self.refreshSettings() }
    }

    /// His revoke of a paired app, after "Are you sure?".
    func revokePairedApp(_ client: String) async -> String? {
        await write({ try await $0.revokePairedApp(client, confirmed: true) }) { await self.refreshSettings() }
    }

    /// His tap on Sleep now, after his "Are you sure?": his computer sleeps until it is woken where it is.
    func sleepHost() async -> String? {
        // No read after: the computer is asleep and answers nothing until it is woken.
        if let why = whyOutOfReach { return why }
        do {
            _ = try await api.sleepHost()
            return nil
        } catch {
            return MCPError.of(error).reason
        }
    }

    /// His tap to let this iPhone unlock his Mac: a new Face ID key, its public half sent to the Mac, which asks his
    /// admin password showing the same short code. Nil when sent, else why not.
    func sendUnlockKey() async -> String? {
        if let why = whyOutOfReach { return why }
        guard UnlockKey.isAvailable else { return "This iPhone has no Secure Enclave." }
        do {
            let key = try UnlockKey.make()
            _ = try await api.sendUnlockKey(.init(publicKey: HostUnlock.hexOf(UnlockKey.publicKeyOf(key))))
            await refreshSettings()
            return nil
        } catch {
            return MCPError.of(error).reason
        }
    }

    /// His one tap in Unlock's sheet: every step still missing, in order, up to the computer's own password prompt. It
    /// stops at the first that fails and says which; the same tap then goes on from there.
    func setUpUnlock() async -> String? {
        for step in UnlockState.now(settings.value).steps {
            let why: String?
            switch step {
            case .turnOn: why = await turnOnUnlock()
            case .sendKey: why = await sendUnlockKey()
            case .openOnComputer: why = await openMacSetupStep("unlock")
            }
            if let why { return "\(step.failed) \(why)" }
        }
        return nil
    }

    private func turnOnUnlock() async -> String? {
        guard let setting = settings.value?.setting(SettingsMap.unlockFromPhone) else { return "Try again." }
        return await changeSetting(setting, to: .bool(true), confirmed: false).refusal
    }

    /// His tap on Unlock now: the locked Mac's challenge, signed after Face ID, handed to its lock screen. Nil when
    /// the Mac unlocked or he cancelled Face ID, else why not.
    func unlockHost() async -> String? {
        if case .failed(let why) = await unlockHostOutcome() { return why }
        return nil
    }

    /// How his unlock ended: unlocked, cancelled at Face ID (nothing to say), or failed with why. A card's Unlock
    /// (`answerTapped`) answers only on `.unlocked`.
    func unlockHostOutcome() async -> HostUnlockOutcome {
        let outcome = await tryUnlockingHost()
        switch outcome {
        case .unlocked: Haptics.play(.success)
        case .failed: Haptics.play(.error)
        case .cancelled: break
        }
        return outcome
    }

    private func tryUnlockingHost() async -> HostUnlockOutcome {
        if let why = whyOutOfReach { return .failed(why) }
        do {
            let challenge = try await api.readUnlockChallenge()
            guard let message = HostUnlock.messageOf(challenge) else {
                return .failed("Your computer sent a challenge Life can’t read.")
            }
            let signature: Data
            do {
                signature = try await Self.signUnlockChallenge(message)
            } catch let error as LAError where error.code == .userCancel || error.code == .appCancel {
                return .cancelled
            } catch {
                // Never drops the key: a missed face, a lockout or a call coming in look the same here, and setting up
                // again needs his Mac. Turning the switch off and on is his way to a new key.
                return .failed(
                    "Face ID didn’t work. Try again, or turn Unlock from iPhone off and on if Face ID changed.")
            }
            let done = try await api.unlockHost(.init(signature: HostUnlock.hexOf(signature)))
            await refreshSettings()
            return done.unlocked ? .unlocked : .failed("Your computer stayed locked.")
        } catch let error as LAError where error.code == .userCancel || error.code == .appCancel {
            return .cancelled
        } catch {
            return .failed(MCPError.of(error).reason)
        }
    }

    /// Runs Face ID + Secure Enclave signing off the main actor without `Task.detached`.
    @concurrent nonisolated private static func signUnlockChallenge(_ message: Data) async throws -> Data {
        try UnlockKey.sign(message)
    }

    /// His tap on "Get a pairing code": mints a fresh 5-minute one-use code for another app.
    internal func mintPairingCode() async -> (code: MintedPairingCode?, failure: String?) {
        if let why = whyOutOfReach { return (nil, why) }
        do {
            return (try await api.mintPairingCode(), nil)
        } catch {
            return (nil, MCPError.of(error).reason)
        }
    }

    /// A thread basic set, all reset in one step, or the last change undone; the thread draws the catalog read after.
    func changeDesign(_ change: DesignChange) async -> String? {
        await write({ try await $0.changeDesign(change) }) { await self.refreshDesignCatalog() }
    }

    /// One change of his profile (his own entry, his goals, what Life may keep).
    func changeDirectoryEntry(_ change: DirectoryEntryChange) async -> String? {
        await write({ try await $0.changeDirectoryEntry(change) }) { await self.refreshSettings() }
    }

    /// His tap on an agent's page: its status, runtime or model. Returns the decoded agent service result (including a
    /// `hand_over` ask receipt id) or Life's refusal reason.
    func changeRegisteredAgent(_ change: AgentSettingChange) async -> (result: AgentChangeResult?, failure: String?) {
        if let why = whyOutOfReach { return (nil, why) }
        let result: AgentChangeResult?
        do {
            result = AgentChangeResult.parsed(try await api.changeRegisteredAgent(change))
        } catch {
            await refreshRegisteredAgents()
            return (nil, MCPError.of(error).reason)
        }
        await refreshRegisteredAgents()
        return (result, nil)
    }

    private func write(_ call: @Sendable (any LifeAPI) async throws -> String, then reread: () async -> Void) async
        -> String?
    {
        if let why = whyOutOfReach { return why }
        do {
            _ = try await call(api)
        } catch {
            await reread()
            return MCPError.of(error).reason
        }
        await reread()
        return nil
    }
}
