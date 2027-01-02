import Foundation
import LifeAppWire
import LifeWire

extension Setup {
    // MARK: - Reading

    /// The window opened: what this Mac is, the helper's answers, the settings, and a read every 3 seconds after.
    public func start() async {
        guard supervisor.currentRole != .helper else { return }
        poll()
        if mac == nil {
            switch await host.computer() {
            case .success(let computer):
                mac = computer
                macReadFailed = false
                supervisor.report(nil, for: .computer)
            case .failure(let failure):
                macReadFailed = true
                supervisor.report(failure, for: .computer)
            }
        }
        await refresh()
        if step == .power { await readPower() }
        if email.isEmpty && suggestedEmail == nil {
            let icloud = await icloudAddress()
            if !icloud.isEmpty { suggestedEmail = icloud }
        }
        await readSettings()
        await readVoiceKey()
    }

    /// The window closed: nothing is read for it any more.
    public func pause() {
        if step == .unlock { cancelUnlockSetup() }
        host.defaults.removeObject(forKey: Self.keptScreenUse)
        pendingPageID = nil
        explicit = nil
        returnFromLangs = nil
        inSourceFlow = false
        permissionReturnOrigin = nil
        polling?.cancel()
        polling = nil
        hostPower = nil
        powerPick = nil
        leavePermissions()
        for task in flowTasks.values { task.cancel() }
        flowTasks.removeAll()
        codex.stop()
        address.stop()
        voice.stop()
        pairing.hideCode()
        supervisor.clearSetupFailures()
    }

    /// The helper's own answer and its integrations, then what the steps do with a fresh read.
    public func refresh() async {
        await supervisor.refresh()
        let enabled = supervisor.integrations.filter(\.isSwitchedOn).map(\.id)
        savedSourceIDs.subtract(enabled)
        let hadTicked = ticked
        ticked.subtract(enabled)
        if ticked != hadTicked { persistTicked() }
        if aiIntegration?.state == .working {
            aiDeferred = nil
            host.defaults.removeObject(forKey: Self.aiDeferredInSetup)
        }
        seedLanguages()
        resolvePage()
        reconcileFirstRunCursorAfterRead()
        settleFailedAI()
        if let info = supervisor.info, Self.isKeyLeftBehind(info, in: host.defaults), !isBackupInFlight {
            await showWaitingKey()
        }
        await readUnsavedKey()
        reconcilePendingKey()
        holdUpdates()
        if let owner = supervisor.info?.owner {
            if name.trimmed.isEmpty { name = owner.name }
            if email.trimmed.isEmpty, let stored = owner.email { email = stored }
            if phone.trimmed.isEmpty, let stored = owner.phone { phone = stored }
        }
        if step == .computerScreen { await readScreenAccess() }
        if step == .unlock { await readUnlockAccess() }
        watchPhone()
        await readMoveList()
    }

    /// Reconciles pre-recorded post-init cursor against live `started` and provider state on first-run resume.
    private func reconcileFirstRunCursorAfterRead() {
        guard explicit == nil, !inSourceFlow, !isRecoveringKey, !returnsToMoveList,
            !host.defaults.bool(forKey: Self.returningFromSettings),
            let info = supervisor.info
        else { return }
        if !info.started, Self.postInitFirstRunSteps.contains(current) {
            current = .ai
        } else if info.started, Self.stepsAfterAI.contains(current), ai == nil, flows["ai"] == nil,
            Self.savedStep(in: host.defaults) == current, isInterruptedAISignIn
        {
            current = .ai
        }
    }

    func poll() {
        polling?.cancel()
        polling = Task { [weak self, host] in
            while !Task.isCancelled {
                do { try await host.sleep(.seconds(3)) } catch { return }
                guard let self, !Task.isCancelled else { return }
                await self.refresh()
            }
        }
    }

    /// The helper's settings (`life settings`): setup reads `sources` there and writes only through it. Backup is marked
    /// ready only by `life backup check` (its key readable and its repository opening with it), never on the setting alone,
    /// which survives a restore without its key.
    public func readSettings(refreshVoice: Bool = true) async {
        guard let read = await readAnswer(["settings"], as: SetupSettings.self, operation: .settings) else { return }
        let check = await readAnswer(["backup", "check"], as: BackupCheck.self, operation: .backupCheck)
        let ready = check?.ready == true
        let becameReady = ready && !hasBackup
        hasBackup = ready
        backupRepository = read.backup?.repository
        hasReadSettings = true
        configuredEngine = read.engine
        aiDeferred = read.aiDeferred
        sources = read.sources ?? []
        reconcileFirstRunCursorAfterRead()
        screenOnPhone = read.host?.screenOnPhone
        unlock.fromPhone = read.host?.unlockFromPhone
        remembersWords = read.screen?.remembersWords
        screenSource = read.screen?.source
        photosSource = read.photos?.source
        hasApplePastCalendar = read.pastCalendar != nil && read.pastCalendar?.account == nil
        todoListBackend = read.todoList?.backend
        openAtLogin = read.openAtLogin
        if refreshVoice && becameReady {
            await refreshVoiceConfiguration()
        }
    }

    /// One setting changed through the helper's gate (`life settings set <key> <value> --setup`), which keeps its defaults;
    /// what it said when it refused is kept for the step that asked.
    @discardableResult
    public func writeSetting(_ key: String, _ value: some Encodable) async -> Bool {
        let json: String
        do { json = try HelperRead.json(value) } catch { saveWhy = HelperReadFailure.decode.reason; return false }
        let wrote = await host.run(["settings", "set", key, json, "--setup"])
        await readSettings()
        guard wrote.code == 0 else {
            let said = wrote.err.trimmed
            saveWhy = said.isEmpty ? "Life couldn't save that." : "Life couldn't save that: \(said)"
            return false
        }
        saveWhy = nil
        return true
    }

    /// The one way setup adds sources: on settings read fresh, since the helper writes them too (`life init`, a linked
    /// network). True when it wrote any not there yet; a source's own defaults are the gate's (Photos' first day). A
    /// refused write throws what the helper said, so no caller goes on as if Life reads them.
    public func addSources(_ names: [String]) async throws(SettingRefused) -> Bool {
        guard !names.isEmpty else { return false }
        let end = step == .sources ? host.progress.start(.sources, at: .sources) : nil
        var outcome = SetupProgress.Outcome.ok
        defer { end?(outcome) }
        guard let fresh = await readAnswer(["settings"], as: SetupSettings.self, operation: .settings),
            let enabled = fresh.sources
        else {
            outcome = .failed
            let why = "Life couldn’t check your sources. Try again."
            saveWhy = why
            throw SettingRefused(why: why)
        }
        sources = enabled
        let new = names.filter { !sources.contains($0) }
        guard !new.isEmpty else { return false }
        guard await writeSetting("sources", sources + new) else {
            outcome = .failed
            throw SettingRefused(why: saveWhy ?? "Life couldn't save that.")
        }
        return true
    }

    /// What voice says of itself (`life voice status`): whether an OpenRouter key is configured.
    public func readVoiceKey() async {
        guard
            let status: VoiceStatus = await readAnswer(
                ["voice", "status"], as: VoiceStatus.self, operation: .voiceStatus)
        else { return }
        voiceKeySet = status.openRouterKey == true
    }

    func readAnswer<T: Decodable>(_ args: [String], as type: T.Type, operation: Supervisor.Operation) async -> T? {
        let answer = await host.run(args)
        switch HelperRead.parse(type, code: answer.code, out: answer.out) {
        case .success(let value): supervisor.report(nil, for: operation); return value
        case .failure(let failure): supervisor.report(failure, for: operation); return nil
        }
    }

    /// The iCloud account's first address (`defaults read MobileMeAccounts Accounts`): what step 2 starts the email with,
    /// nothing on a Mac signed out of iCloud.
    private func icloudAddress() async -> String {
        let out = await host.icloudAccounts()
        let address = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/
        return out.firstMatch(of: address).map { String($0.0) } ?? ""
    }

    // MARK: - The steps

    /// The steps whose answer he still has to give, in order: one whose answer is known is skipped.
    public var live: [SetupStep] {
        var pages = catalog.map(SetupStep.firstRun) ?? []
        if current == .pair, explicit == nil, checkedFolders, folders.isEmpty, backupWhy == nil {
            pages.removeAll { $0 == .backup }
        }
        return SetupStep.live(firstRun: pages, explicit: explicit, isKnown: isKnown)
    }

    /// Groups `sources` and `messaging` under one progress dot (the Apps stage).
    private static func groupedProgressSteps(_ steps: [SetupStep]) -> [SetupStep] {
        guard steps.contains(.sources) else { return steps }
        return steps.filter { $0 != .messaging }
    }

    /// Progress dots shown in the footer: first-run steps (with `sources` and `messaging` grouped under one dot)
    /// during initial setup, the standalone Connect apps chain (`sources` + eligible `far`), and empty on standalone
    /// outside pages or recovery.
    public var progressSteps: [SetupStep] {
        if isRecoveringKey { return [] }
        if inSourceFlow, step == .sources || step == .messaging || step == .far {
            let chain: [SetupStep] = isFarEligible ? [.sources, .messaging, .far] : [.sources, .messaging]
            return Self.groupedProgressSteps(chain)
        }
        if explicit != nil || isScreenAlone || isUnlockAlone || isPermissionsSettings {
            return []
        }
        return Self.groupedProgressSteps(live)
    }

    var isPermissionsSettings: Bool { step == .permissions && permissionsMode == .settings }

    /// The step shown: an active key recovery interrupt shows Backup without creating an explicit visit;
    /// an explicitly opened page stays active; otherwise the reached first-run step or next unanswered step.
    public var step: SetupStep {
        if isRecoveringKey { return .backup }
        return SetupStep.shown(
            reached: current, firstRun: catalog.map(SetupStep.firstRun) ?? [], explicit: explicit, live: live)
    }

    public var needsIdentityConfirmation: Bool {
        supervisor.info?.started != true && !isAIRunning && !hasMatchingIdentityConfirmation
    }

    /// Whether he has a step to go back to.
    public var canGoBack: Bool {
        // Unlock comes once his phone is paired: there is nothing left to go back to.
        guard !deferringAI, closingState == nil, !(step == .pair && pairing.isPaired), step != .unlock else {
            return false
        }
        if isRecoveringKey || (step == .backup && (backupKey != nil || isKeyUnread)) { return false }
        if returnsToMoveList { return true }
        if step == .move {
            return effectiveMoveMode == .arrive && moveBusy == nil
        }
        if inSourceFlow {
            return step == .messaging || step == .far
        }
        if step == .voice || (step == .computerScreen && screenAt > 0) || (step == .langs && returnFromLangs != nil) {
            return true
        }
        if explicit != nil || isScreenAlone || isUnlockAlone || isPermissionsSettings {
            return false
        }
        if step == .permissions && permissionsMode == .move {
            return false
        }
        guard let at = live.firstIndex(of: step) else { return false }
        return at > 0
    }

    /// The window opened at a step by id (the menu's pairing step): Back and the dots follow from there.
    /// Explicit visits never overwrite the durable first-run cursor (`keptStep`).
    public func jump(to step: SetupStep?) {
        if self.step == .unlock, step != .unlock { cancelUnlockSetup() }
        if step != .langs { returnFromLangs = nil }
        isRecoveringKey = false
        closingState = nil
        if step == .power {
            hostPower = nil
            powerPick = nil
            saveWhy = nil
        }
        explicit = step
        inSourceFlow = step == .sources
        if let step { keep(step) }
        if step == .voice { voice.enter() } else { voice.stop() }
        // The window is kept once closed, its page too: still on the last phone, it has no code and no way on.
        if step == .pair, pairing.isPaired { pairing.enter() }
    }

    /// The answer's tap: driven by entry intent (never catalog membership).
    /// Standalone Connect apps chains `sources -> messaging -> eligible far` then ends.
    /// Explicit AI setup returns to History when AI is enabled with usable input and no picked range.
    /// Any other standalone explicit visit ends by itself. First-run movement advances and saves `keptStep`.
    public func advance() {
        if step == .ai && needsIdentityConfirmation { return }
        if isRecoveringKey || (step == .backup && (backupKey != nil || isKeyUnread)) { return }
        if returnsToMoveList {
            showMoveList()
            return
        }
        if step == .langs, let backStep = returnFromLangs {
            returnFromLangs = nil
            jump(to: backStep)
            return
        }
        if inSourceFlow {
            if step == .sources {
                explicit = .messaging
                current = .messaging
                return
            }
            if step == .messaging {
                if isFarEligible {
                    explicit = .far
                    current = .far
                    return
                }
                end()
                return
            }
            end()
            return
        }
        if explicit == .ai {
            if isFarEligible {
                explicit = .far
                current = .far
                return
            }
            end()
            return
        }
        if explicit != nil {
            if (step == .computerScreen || step == .unlock), supervisor.info?.started == false {
                explicit = nil
                keep(.ai)
                return
            }
            end()
            return
        }
        if step == live.last {
            end()
            return
        }
        move(1)
    }

    func end() { end(pairing.isPaired || supervisor.info?.phonePaired == true ? .connected : .pairLater) }

    /// The one way setup ends: never over a recovery key he has not saved, read yet or not.
    /// Closing an explicit detour preserves the first-run cursor (`keptStep`) and `reachedEnd`.
    func end(_ state: ClosingState) {
        if returnsToMoveList {
            showMoveList()
            return
        }
        guard backupKey == nil, !isKeyUnread else {
            openKeyRecovery()
            return
        }
        let wasExplicit = explicit != nil || inSourceFlow
        inSourceFlow = false
        endingExplicitVisit = wasExplicit
        closingState = state
    }

    public func back() {
        guard !savingFar else { return }
        if isRecoveringKey || (step == .backup && (backupKey != nil || isKeyUnread)) { return }
        if returnsToMoveList {
            if step == .permissions {
                completePermissions()
            } else {
                showMoveList()
            }
            return
        }
        if step == .move {
            leaveMoveArrive()
            return
        }
        if step == .voice {
            leaveVoiceScreen()
            return
        }
        if step == .langs, let backStep = returnFromLangs {
            returnFromLangs = nil
            jump(to: backStep)
            return
        }
        if step == .computerScreen, screenAt > 0 {
            showUseBefore()
            return
        }
        if inSourceFlow {
            if step == .far {
                explicit = .messaging
                current = .messaging
                return
            }
            if step == .messaging {
                explicit = .sources
                current = .sources
                return
            }
        }
        move(-1)
    }

    func move(_ by: Int) {
        if let next = SetupStep.moved(from: step, by: by, live: live) {
            backingIntoBackup = by < 0 && next == .backup
            explicit = nil
            keep(next)
        }
    }

    func keep(_ step: SetupStep) {
        if step != .backup { backingIntoBackup = false }
        if step != .permissions {
            cancelSettingsReturn()
        } else {
            invalidatePermissionAttempt()
        }
        if step == .messaging { askedFullDiskAccess = false }
        current = step
        // Only first-run movement writes the durable first-run cursor; explicit visits and recovery never overwrite it.
        if explicit == nil && !inSourceFlow && !isRecoveringKey && !returnsToMoveList {
            host.defaults.set(step.rawValue, forKey: Self.keptStep)
        }
    }

    /// Which answers make a first-run step unnecessary: the AI's only once it works or is deliberately deferred.
    private func isKnown(_ step: SetupStep) -> Bool {
        switch step {
        case .permissions: return isPermissionsCompleted || supervisor.info?.started == true
        case .computerScreen:
            // Its last yes makes it known while it still shows: it leaves by its own answer.
            return current != .computerScreen && isEveryScreenUseReady
        case .unlock:
            guard current != .unlock else { return false }
            return supervisor.info?.phonePaired != true || supervisor.info?.unlockFromPhone != false
        case .ai:
            return supervisor.info?.started == true && ai == nil
                && (aiIntegration?.state == .working || isDeliberatelyDeferredAI)
        case .far:
            // A saved History page can reopen before the first integration refresh completes.
            if current == .far { return isDeliberatelyDeferredAI || aiIntegration?.howFarBack?.picked != nil }
            return !isFarEligible
        case .backup: return hasBackup && backupKey == nil
        case .address, .power, .agents, .move, .voice: return true
        case .computer, .langs, .sources, .messaging, .pair: return false
        }
    }

    /// The AI's integration: what "How far back" prices, and where DeepSeek's first word shows.
    public var aiIntegration: Integration? { supervisor.integrations.first { $0.id == "ai" } }

    // MARK: - Flows

    /// Cancels a running setup flow so the owner can retry or choose another option.
    public func cancelFlow(_ key: String) {
        flowTasks[key]?.cancel()
    }

    /// Runs a flow from its current line: each line once, in order, and a failed line stops it until its fix runs it again.
    public func runFlow(_ key: String) async {
        guard let flow = flows[key], !flow.running else { return }
        if key == "ai", codex.isBusy || agentAccounts.isAsking || agentAccounts.signIn != nil { return }
        flow.running = true
        flow.why = nil
        let task: Task<Void, Never> = Task { @MainActor [weak self] in
            await self?.executeFlow(key, flow: flow)
        }
        flowTasks[key] = task
        await task.value
        if flowTasks[key] == task { flowTasks[key] = nil }
    }
}
