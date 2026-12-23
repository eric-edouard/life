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

    /// One more setup step he doesn't need, added to those Life holds now.
    func skipSetupStep(_ id: String) async -> String? {
        await write({
            let skipped = try await $0.readSkippedSetupSteps()
            return try await $0.changeSetting(
                SettingChangeRequest(key: "setupSkipped", value: skipped.with(.string(id), isIn: true), confirmed: true)
            )
        }) {
            await self.refreshSettings()
        }
    }

    func undoSkip(_ undo: SetupStep.Undo) async -> String? {
        await sendSetting(undo.key, undo.value, confirmed: true)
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

    /// His one tap in Unlock's sheet, or its Set up again: up to the computer's own password prompt, which shows the same
    /// short code (`UnlockSetUp`). Nil when it opened, else what failed and why.
    func setUpUnlock(again: Bool) async -> String? {
        if let why = whyOutOfReach { return why }
        return await UnlockSetUp(
            state: { UnlockState.now(self.settings.value) }, reread: rereadUnlock, turnOn: turnOnUnlock,
            makeKey: { try UnlockKey.make(held: self.settings.value?.hostUnlock) },
            sendKey: {
                _ = try await self.api.sendUnlockKey(.init(publicKey: HostUnlock.hexOf(UnlockKey.publicKeyOf($0))))
            },
            openOnComputer: { await self.openMacSetupStep("unlock") }, reason: { MCPError.of($0).reason }
        ).run(again: again)
    }

    /// Where the computer stands with this iPhone's keys, read now; the ones it has left behind go. False when it didn't
    /// answer, and then nothing goes.
    func rereadUnlock() async -> Bool {
        guard await rereadSettings() else { return false }
        UnlockKey.dropSuperseded(trusted: settings.value?.hostUnlock?.trustedCode)
        return true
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

    /// The code of this iPhone's key that the computer trusts, from the last read.
    private var trustedUnlockKey: String? {
        UnlockKeys.signer(UnlockKey.codes, trusted: settings.value?.hostUnlock?.trustedCode)
    }

    private func tryUnlockingHost() async -> HostUnlockOutcome {
        if let why = whyOutOfReach { return .failed(why) }
        do {
            // An old read may name a key the computer has since replaced: never Face ID for a refusal.
            let isFresh = UnlockKeys.isFresh(readAt: settings.loadedAt, now: .now)
            if !isFresh || UnlockKey.codes.count != 1 || trustedUnlockKey == nil, !(await rereadUnlock()) {
                return .failed("Your computer didn’t answer. Try again.")
            }
            guard let trusted = trustedUnlockKey else {
                return .failed("Your computer doesn’t trust this iPhone’s key. Set up Unlock in Settings, Computer.")
            }
            let challenge = try await api.readUnlockChallenge()
            guard let message = HostUnlock.messageOf(challenge) else {
                return .failed("Your computer sent a challenge Life can’t read.")
            }
            let signature: Data
            do {
                signature = try await Self.signUnlockChallenge(message, code: trusted)
            } catch let error as LAError where error.code == .userCancel || error.code == .appCancel {
                return .cancelled
            } catch {
                // Never drops the key: a missed face, a lockout or a call coming in look the same here, and setting up
                // again needs his Mac. Set up again in Unlock's sheet is his way to a new key.
                let way =
                    " If Face ID changed on this iPhone, unlock at the computer, then choose Set up again in Settings, Computer, Unlock."
                let isOffered = UnlockState.now(settings.value).offersSetUpAgain
                return .failed("Face ID didn’t work. Try again.\(isOffered ? way : "")")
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
    @concurrent nonisolated private static func signUnlockChallenge(_ message: Data, code: String) async throws -> Data
    {
        try UnlockKey.sign(message, code: code)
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
