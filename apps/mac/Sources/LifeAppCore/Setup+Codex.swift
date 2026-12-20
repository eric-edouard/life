import Foundation
import LifeAppWire

/// Step 3's Codex controls: its models, update, removal and voice sign-in, each one managed action at a time
/// (`CodexAction`). Its state lives on `Setup` (`Setup.swift`).
extension Setup {
    /// Cancels an active managed Codex update, removal or model operation.
    public func cancelCodexAction() {
        codexTask?.cancel()
    }

    /// Loads available models from the managed Codex installation.
    public func loadCodexModels(quietOnEmpty: Bool = false) async {
        guard !isCodexBusy else { return }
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
            switch HelperRead.parse([String].self, code: answer.code, out: answer.out) {
            case .success(let models):
                codexModels = models
                if let current = selectedCodexModel, !models.contains(current) {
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
        guard !isCodexBusy, !model.trimmed.isEmpty else { return }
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
            codexWhy = nil
            lastFailedCodexAction = nil
        }
    }

    /// Updates the managed Codex installation and refreshes available models on success.
    public func updateCodex() async {
        guard !isCodexBusy else { return }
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
            codexWhy = nil
            lastFailedCodexAction = nil
            succeeded = true
            await refresh()
        }
        if succeeded {
            await loadCodexModels(quietOnEmpty: true)
        }
    }

    /// Voice keeps its ChatGPT credentials separate from memory and agents.
    public func signInForVoice() async {
        guard showsCodexControls, !isCodexBusy else { return }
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
            lastFailedCodexAction = nil
            await refresh()
        }
    }

    /// Removes managed Codex binaries while preserving login and pending work.
    public func removeCodex() async {
        guard !isCodexBusy else { return }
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
            flows["ai"] = nil
            codexStatus = "Codex removed. Your sign-in and pending work were kept."
            codexWhy = nil
            lastFailedCodexAction = nil
            await refresh()
        }
    }

    /// Retries the most recent failed or cancelled managed Codex action.
    public func retryCodexAction() async {
        guard let action = lastFailedCodexAction else { return }
        switch action {
        case .signingIn:
            guard showsCodexControls, !isCodexBusy else { return }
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
        codexWhy = nil
        if action != .loadingModels { codexStatus = nil }
        let task: Task<Void, Never> = Task { @MainActor in
            await work()
        }
        codexTask = task
        await task.value
        codexTask = nil
        codexAction = nil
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
    }
}
