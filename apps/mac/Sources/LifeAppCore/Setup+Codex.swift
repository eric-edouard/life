import Foundation
import LifeAppWire

/// Codex controls: scope reading, explicit linking, models, update, removal and voice sign-in, each one managed action
/// at a time (`CodexAction`). Its state lives on `Setup` (`Setup.swift`).
extension Setup {
    /// Parses `life sign-in codex scope` output: `linked` or `separate` on exit 0; any error or other text is unknown.
    public static func parseCodexScope(_ result: SetupHost.Ran) -> CodexScope {
        guard result.code == 0 else { return .unknown }
        switch result.out.trimmed {
        case "linked": return .linked
        case "separate": return .separate
        default: return .unknown
        }
    }

    /// Reads whether Life's memory ChatGPT login is linked with the primary Codex account; never mutates accounts.
    public func readCodexScope() async {
        let answer: SetupHost.Ran = await host.run(["sign-in", "codex", "scope"])
        codexScope = Self.parseCodexScope(answer)
    }

    /// Whether `account` is the primary default Codex instance sharing Life's private ChatGPT login.
    public func isLinkedPrimaryCodex(_ account: AgentAccount) -> Bool {
        codexScope == .linked && account.instanceId == "codex" && !account.canRemove
    }

    /// Cancels an active managed Codex update, removal, link or model operation while cancellation is allowed.
    public func cancelCodexAction() {
        guard canCancelCodexAction else { return }
        codexTask?.cancel()
    }

    /// Explicitly links an existing Mac to use Life's memory ChatGPT login for memory, voice summaries, and the primary
    /// default Codex account, restarting services after success before showing completion.
    public func linkCodex() async {
        guard showsCodexControls,
            codexScope == .separate || lastFailedCodexAction == .linking,
            codexScope != .linked,
            !isAIBusy,
            agentSignIn == nil
        else { return }
        agentChanges += 1
        await runCodexAction(.linking) { [weak self] in
            await self?.performLinkCodex()
        }
    }

    private func performLinkCodex() async {
        codexProgress = "Checking Codex…"
        var didLink = false
        let code: Int32 = await host.stream(["sign-in", "codex", "link"]) { line in
            self.applyCodexLinkLine(line, didLink: &didLink)
        }
        if Task.isCancelled {
            failCodex(.linking, why: "Cancelled.")
            return
        }
        host.activate()
        guard code == 0, didLink else {
            await readCodexScope()
            failCodex(.linking, why: "Couldn’t link ChatGPT accounts.")
            return
        }
        await finishLinkCodexRestart()
    }

    private func applyCodexLinkLine(_ line: String, didLink: inout Bool) {
        switch line {
        case "installing": codexProgress = "Installing Codex…"
        case "reused":
            codexProgress = "Using your signed-in ChatGPT account…"
        case "signing-in": codexProgress = "Waiting for sign-in…"
        case "signing-in-again":
            codexProgress =
                "One more ChatGPT sign-in for Life’s private memory home. Your personal Codex settings stay untouched."
        case "linked":
            didLink = true
            codexProgress = "Applying linked login…"
        default: break
        }
    }

    private func finishLinkCodexRestart() async {
        canCancelCodexAction = false
        codexProgress = "Restarting Life…"
        await supervisor.restart()
        if Task.isCancelled {
            failCodex(.linking, why: "Cancelled.")
            return
        }
        await refresh()
        await readCodexScope()
        if agents != nil { await readAgents() }
        guard codexScope == .linked else {
            failCodex(.linking, why: "Couldn’t confirm linked ChatGPT account.")
            return
        }
        codexStatus = "Login linked. Check the account status above."
        lastCodexFeedbackAction = .linking
        codexWhy = nil
        lastFailedCodexAction = nil
    }

    /// Loads available models from the managed Codex installation.
    public func loadCodexModels(quietOnEmpty: Bool = false) async {
        guard !isAIBusy, agentSignIn == nil else { return }
        await runCodexAction(.loadingModels) { [weak self, host] in
            guard let self else { return }
            let answer: SetupHost.Ran = await host.run(["sign-in", "codex", "models"])
            if Task.isCancelled {
                failCodex(.loadingModels, why: "Cancelled.")
                return
            }
            if quietOnEmpty, answer.code == 0, answer.out.trimmed.isEmpty {
                codexModels = []
                lastFailedCodexAction = nil
                return
            }
            switch HelperRead.parse([CodexMemoryModel].self, code: answer.code, out: answer.out) {
            case .success(let models):
                codexModels = models
                if let current = selectedCodexModel, !models.contains(where: { $0.id == current }) {
                    selectedCodexModel = nil
                }
                codexWhy = nil
                lastFailedCodexAction = nil
            case .failure:
                failModelAction(.loadingModels, error: answer.err, fallback: "Couldn’t load models.")
            }
        }
    }

    /// Selects a supported Codex model via the CLI; preserves the prior pick on failure.
    public func selectCodexModel(_ model: String) async {
        guard !isAIBusy, agentSignIn == nil, !model.trimmed.isEmpty else { return }
        let picked: String = model.trimmed
        await runCodexAction(.selectingModel(picked)) { [weak self, host] in
            guard let self else { return }
            let answer: SetupHost.Ran = await host.run(["sign-in", "codex", "model", picked])
            if Task.isCancelled {
                failCodex(.selectingModel(picked), why: "Cancelled.")
                return
            }
            guard answer.code == 0 else {
                failModelAction(.selectingModel(picked), error: answer.err, fallback: "Model unavailable")
                return
            }
            selectedCodexModel = picked
            codexStatus = "Model set to \(picked)."
            lastCodexFeedbackAction = .selectingModel(picked)
            codexWhy = nil
            lastFailedCodexAction = nil
        }
    }

    /// Updates the managed Codex installation and refreshes available models on success.
    public func updateCodex() async {
        guard !isAIBusy, agentSignIn == nil else { return }
        var succeeded: Bool = false
        await runCodexAction(.updating) { [weak self, host] in
            guard let self else { return }
            var version: String = ""
            let code: Int32 = await host.stream(["sign-in", "codex", "update"]) { line in
                if line.hasPrefix("updated: ") {
                    version = String(line.dropFirst("updated: ".count)).trimmed
                }
            }
            if Task.isCancelled {
                failCodex(.updating, why: "Cancelled.")
                return
            }
            guard code == 0 else {
                failCodex(.updating, why: "Codex couldn’t update.")
                return
            }
            codexStatus = version.isEmpty ? "Codex is up to date." : "Updated Codex to \(version)."
            lastCodexFeedbackAction = .updating
            codexWhy = nil
            lastFailedCodexAction = nil
            succeeded = true
            await refresh()
        }
        if succeeded {
            await loadCodexModels(quietOnEmpty: true)
        }
    }

    /// Separate ChatGPT sign-in for voice summaries when accounts are not linked.
    public func signInForVoice() async {
        guard showsCodexControls, codexScope != .linked, !isAIBusy, agentSignIn == nil else { return }
        await runCodexAction(.signingInForVoice) { [weak self, host] in
            guard let self else { return }
            let code: Int32 = await host.stream(["voice", "sign-in-chatgpt"]) { _ in () }
            guard !Task.isCancelled, code == 0 else {
                failCodex(
                    .signingInForVoice,
                    why: Task.isCancelled ? "Cancelled." : "Couldn’t sign in to ChatGPT for voice summaries."
                )
                return
            }
            codexStatus = "Signed in to ChatGPT for voice summaries."
            lastCodexFeedbackAction = .signingInForVoice
            lastFailedCodexAction = nil
            host.activate()
            await refresh()
        }
    }

    /// Removes managed Codex binaries while preserving login and pending work.
    public func removeCodex() async {
        guard !isAIBusy, agentSignIn == nil else { return }
        agentChanges += 1
        await runCodexAction(.removing) { [weak self, host] in
            guard let self else { return }
            let code: Int32 = await host.stream(["sign-in", "codex", "remove"]) { _ in () }
            if Task.isCancelled {
                failCodex(.removing, why: "Cancelled.")
                return
            }
            guard code == 0 else {
                failCodex(.removing, why: "Codex couldn’t be removed.")
                return
            }
            codexModels = []
            selectedCodexModel = nil
            codexUsesInitialSetup = false
            flows["ai"] = nil
            codexStatus = "Codex removed. Your sign-in and pending work were kept."
            lastCodexFeedbackAction = .removing
            codexWhy = nil
            lastFailedCodexAction = nil
            await refresh()
            await readCodexScope()
            if agents != nil { await readAgents() }
        }
    }

    /// Retries the most recent failed or cancelled managed Codex action.
    public func retryCodexAction() async {
        guard let action = lastFailedCodexAction else { return }
        switch action {
        case .linking: await linkCodex()
        case .signingIn:
            guard showsCodexControls, !isAIBusy, agentSignIn == nil else { return }
            await pick(.codexCLI)
            if showsCodexControls { await loadCodexModels() }
        case .signingInForVoice: await signInForVoice()
        case .updating: await updateCodex()
        case .removing: await removeCodex()
        case .loadingModels: await loadCodexModels()
        case .selectingModel(let model): await selectCodexModel(model)
        }
    }

    private func runCodexAction(_ action: CodexAction, work: @escaping @MainActor () async -> Void) async {
        codexAction = action
        codexProgress = nil
        canCancelCodexAction = true
        codexWhy = nil
        if action != .loadingModels { codexStatus = nil }
        let task: Task<Void, Never> = Task { @MainActor in
            await work()
        }
        codexTask = task
        await task.value
        codexTask = nil
        codexAction = nil
        codexProgress = nil
        canCancelCodexAction = true
    }

    private func failModelAction(_ action: CodexAction, error: String, fallback: String) {
        if error.trimmed == "Sign in to Codex to refresh models." {
            codexModels = []
            codexStatus = nil
            failCodex(.signingIn, why: "Sign in with ChatGPT to see your models.")
        } else {
            failCodex(action, why: fallback)
        }
    }

    private func failCodex(_ action: CodexAction, why: String) {
        codexWhy = why
        lastFailedCodexAction = action
        lastCodexFeedbackAction = action
    }
}
