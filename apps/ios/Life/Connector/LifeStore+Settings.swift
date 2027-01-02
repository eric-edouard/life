import Foundation
import LifeMessaging
import LifeNavigation
import LifeSettingsMeta
import LifeReadState
import LifeSettingsCore
import LifeTransport
import LifeUI
import LifeWire
import UIKit

// His taps on Settings: a setting through `change_setting`, an instruction through `apply_owner_instruction` or
// `delete_from_memory`, a Mac step, a paired app, a thread basic, his directory, his agents. Each read again after, so
// the screen shows what Life holds; a failure is Life's reason in words.
extension LifeStore {
    /// His pick of `setting`'s whole value (null: its default), `confirmed` once he said "Are you sure?". A pick passed
    /// by a newer one while it waited is not sent, and says so.
    /// `under`: the key whose newer pick passes this one, when one control writes several.
    func changeSetting(
        _ setting: Setting, to value: SettingValue, confirmed: Bool, acceptsRetention: String? = nil,
        under: String? = nil
    ) async -> SettingSave {
        let period: ReportingPeriod? =
            switch setting.key {
            case "reporting.analytics": usagePeriod
            case "reporting.diagnostics": errorPeriod
            default: nil
            }
        if let period, let client = pairedClientID {
            let pick = period.begin(client: client, on: value.isOn)
            if !value.isOn {
                if period === usagePeriod {
                    PhoneReport.UsageTracker.reset()
                } else {
                    PhoneReport.FailureTracker.reset()
                    HeldReports().clear()
                }
            }
            return await settingSaves.pick(under ?? setting.key) {
                guard client == pairedClientID, pick == period.version else { return SettingSaves.unread }
                return await sendSetting(setting.key, value, confirmed: confirmed, acceptsRetention: acceptsRetention) {
                    saved in
                    period.finish(pick, client: client, enabled: saved && value.isOn)
                }
            }
        }
        return await settingSaves.pick(under ?? setting.key) {
            await sendSetting(setting.key, value, confirmed: confirmed, acceptsRetention: acceptsRetention)
        }
    }

    /// His one pick that writes several settings at once, all or none. None with `acceptsRetention`: he keeps the model
    /// he has, and a choice made meanwhile on another device stands.
    func changeSettings(
        _ changes: [SettingChangeRequest.Change], acceptsRetention: String? = nil, under key: String
    ) async -> SettingSave {
        await settingSaves.pick(key) {
            await write({
                try await $0.changeSetting(
                    SettingChangeRequest(changes: changes, confirmed: true, acceptsRetention: acceptsRetention))
            }) {
                await self.refreshSettings()
            }
        }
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
        _ setting: Setting, confirmed: Bool, acceptsRetention: String? = nil,
        by change: (SettingValue) -> SettingValue
    ) async -> SettingSave {
        await settingSaves.change(
            setting.key,
            read: {
                guard await rereadSettings(), let held = settings.value?.setting(setting.key), !held.isUnavailable
                else { return nil }
                return held.value
            }, by: change,
            send: { await sendSetting(setting.key, $0, confirmed: confirmed, acceptsRetention: acceptsRetention) })
    }

    /// What `place` plays from now on: a sound's id, `default`, or nil for no choice of its own.
    func changeSound(_ sound: String?, of place: SoundPlace) async -> SettingSave {
        guard let scope = place.scope else {
            guard case .kind(let kind) = place,
                let setting = settings.value?.setting(SettingsMap.notificationSounds)
            else { return .refused(SettingSaves.unread) }
            return await changeSetting(setting, confirmed: false) { held in
                var kinds: [String: SettingValue] = if case .record(let kinds) = held { kinds } else { [:] }
                kinds[kind] = sound.map(SettingValue.string)
                return .record(kinds)
            }
        }
        return await settingSaves.pick("sound.\(place.ref ?? place.name)") {
            await write({
                let text = try await $0.changeLocalChatState(
                    ChatMarksChange(scope, sound: sound.map { .set($0) } ?? .clear))
                try ChatListStore.confirm(text, sound: sound)
                return text
            }) {
                await self.refreshSettings()
            }
        }
    }

    private func sendSetting(
        _ key: String, _ value: SettingValue, confirmed: Bool, acceptsRetention: String? = nil,
        finished: ((Bool) -> Void)? = nil
    ) async -> String? {
        let refusal = await write(
            {
                try await $0.changeSetting(
                    SettingChangeRequest(
                        key: key, value: value, confirmed: confirmed, acceptsRetention: acceptsRetention))
            }, finished: finished
        ) {
            await self.refreshSettings()
        }
        // Whether or not the settings could be read again after it.
        if refusal == nil, key == HiddenSources.key { searchHistory.forgetAll() }
        return refusal
    }

    /// One setup step he doesn't need, or needs again.
    func changeSkippedSetupStep(_ id: String, isSkipped: Bool) async -> String? {
        await write({ try await $0.changeSkippedSetupStep(id, isSkipped: isSkipped) }) {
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

    /// Allowlisted overview request to the paired computer; adds the bearer in Swift and returns real HTTP status + body.
    func overviewRequest(
        method: String, path: String, query: [URLQueryItem], body: Data?, contentType: String?,
        timeout: TimeInterval, for target: PairingTarget
    ) async throws -> OverviewHTTPResponse {
        try await api.overviewRequest(
            method: method, path: path, query: query, body: body, contentType: contentType,
            timeout: timeout, for: target)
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
        return await send(request)
    }

    /// His "Turn on" of OpenRouter, after "Are you sure?".
    func turnOnOpenRouter() async -> AIAccountActResult {
        if let why = whyOutOfReach { return .failed(why) }
        guard !isActingOnAIAccount else { return .failed("Life is still working on your last tap.") }
        return await send(.turnOnOpenRouter)
    }

    private func send(_ request: AIAccountChangeRequest) async -> AIAccountActResult {
        isActingOnAIAccount = true
        defer { isActingOnAIAccount = false }
        let result: AIAccountActResult
        do {
            let answer = try await api.changeAIAccount(request)
            result = answer.result == .done ? .done : .unsure(answer.note ?? request.unsure.note ?? "")
        } catch {
            let why = MCPError.of(error)
            if case .needsUpdate(let words) = why { result = .needsUpdate(words) } else { result = .failed(why.reason) }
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

    func setReporting(usage: Bool, errors: Bool) async -> Bool {
        guard whyOutOfReach == nil else { return false }
        let request = SettingChangeRequest(
            changes: [
                .init(key: "reporting.analytics", value: .bool(usage)),
                .init(key: "reporting.diagnostics", value: .bool(errors)),
            ], confirmed: true, initialReporting: true)
        do {
            _ = try await api.changeSetting(request)
            await refreshSettings()
            return true
        } catch {
            guard await rereadSettings() else { return false }
            return settings.value?.reportingUnanswered == false
        }
    }

    /// His instruction from the screen. Nil when done, else why not.
    func applyOwnerInstruction(_ request: InstructionRequest) async -> String? {
        await write({ try await $0.applyOwnerInstruction(request) }) { await self.refreshInstructions() }
    }

    /// His Delete of an instruction, `said` the line's own words. Nil when done, else why not.
    func deleteInstruction(_ id: String, said: String) async -> String? {
        await write({ try await $0.deleteInstruction(id, said: said) }) {
            self.searchHistory.forgetAll()
            await self.refreshInstructions()
        }
    }

    /// Today's screen on his computer, for its page in Settings.
    var screenTodayWay: ScreenTodayStore.Way {
        ScreenTodayStore.Way(
            read: { [self] in
                // Its switch and whether his computer still has to allow it move with it.
                async let settings: Void = refreshSettings()
                let today = await rereadScreenToday()
                await settings
                return today
            },
            forget: { [self] from, to in
                // Life refuses a time still to come, and a phone's clock can be a little ahead of the computer's.
                await forgetScreen(
                    from: from, to: max(from.addingTimeInterval(1), to.addingTimeInterval(-2)),
                    said: "Forget recent screen")
            },
            exclude: { [self] name, isExcluded in
                guard let setting = settings.value?.setting(SettingsMap.excludedApps) else {
                    return "Your computer didn’t answer. Try again."
                }
                return await changeSetting(setting, confirmed: false) { held in
                    held.with(.string(name), isIn: isExcluded)
                }.refusal
            })
    }

    /// His Forget of what his computer's screen showed between two instants, `said` the button's words. False when Life
    /// didn't say it is gone.
    func forgetScreen(from: Date, to: Date, said: String) async -> Bool {
        guard whyOutOfReach == nil else { return false }
        do {
            try await api.forgetScreen(from: from, to: to, said: said)
            searchHistory.forgetAll()
            return true
        } catch {
            return false
        }
    }

    /// His tap on a Mac step: it opens on his Mac, and reads `waiting` until it changes.
    func openMacSetupStep(_ step: String) async -> String? {
        await write({ try await $0.openMacSetupStep(step) }) { await self.refreshSettings() }
    }

    /// His revoke of a paired app, after "Are you sure?".
    func revokePairedApp(_ client: String) async -> String? {
        await write({ try await $0.revokePairedApp(client, confirmed: true) }) { await self.refreshSettings() }
    }

    /// His change of a connected Life. Nil when done, else why not.
    func changeConnectedLife(_ change: ConnectedLifeChange) async -> String? {
        await write({ try await $0.manageConnectedLife(change) }) { await self.refreshConnectedLives() }
    }

    /// A new invite for someone else's Life; the one before stops working.
    func inviteLife(_ change: ConnectedLifeChange) async -> (invite: ConnectedLifeInvite?, failure: String?) {
        if let why = whyOutOfReach { return (nil, why) }
        do {
            return (try ConnectedLifeInvite.parsed(try await api.manageConnectedLife(change)), nil)
        } catch {
            return (nil, MCPError.of(error).reason)
        }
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

    /// One try at unlocking his computer: a card's Unlock (`answerTapped`) answers with `ownerVerified` on `.unlocked`
    /// and settles locally on `.alreadyOpen` (the host already withdrew open unlock cards on `not-locked`). A phone
    /// without the computer's password asks for it first, and goes on once it is kept.
    func unlockHostOutcome() async -> HostUnlockOutcome {
        if settings.value == nil { await refreshSettings() }
        if PhoneServices.canUnlockComputer, !isOutOfReach, unlock.state(settings.value).needsPassword {
            guard await askForUnlockPassword() else { return .cancelled }
        }
        // Held through a try: leaving the app mid-unlock must not drop the answer.
        let awake = Awake()
        awake.id = UIApplication.shared.beginBackgroundTask(withName: "unlock") { awake.end() }
        defer { awake.end() }
        let outcome = await unlock.run(api: api, isOutOfReach: isOutOfReach, state: unlock.state(settings.value))
        if outcome == .unlocked || outcome == .alreadyOpen { await refreshSettings() }
        return outcome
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

    /// The code that pairs a new phone, once this phone knows it's him. Only its page holds it.
    internal func makeNewPhoneCode() async -> (code: NewPhoneCode?, failure: String?) {
        if let why = whyOutOfReach { return (nil, why) }
        if let refusal = await Self.verifyDeviceOwner(reason: PhoneServices.ownerReason) {
            let line = refusal.line(setPasscode: PhoneServices.setPasscode)
            return (nil, line.replacing(" Nothing was sent.", with: ""))
        }
        do {
            return (try await api.makeNewPhoneCode(), nil)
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

    private func write(
        _ call: @Sendable (any LifeAPI) async throws -> String, finished: ((Bool) -> Void)? = nil,
        then reread: () async -> Void
    ) async
        -> String?
    {
        if let why = whyOutOfReach { finished?(false); return why }
        do {
            _ = try await call(api)
        } catch {
            finished?(false)
            await reread()
            return MCPError.of(error).reason
        }
        finished?(true)
        await reread()
        return nil
    }
}
