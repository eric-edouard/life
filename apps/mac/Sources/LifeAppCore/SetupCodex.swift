import Foundation
import LifeAppWire
import Observation

/// Codex controls: models, update and removal, each one managed action at a time (`CodexAction`).
@preconcurrency @MainActor @Observable
public final class SetupCodex {
    /// Compatible models reported by the managed Codex binary.
    public internal(set) var models: [CodexMemoryModel] = []
    /// Model currently selected by the owner during Codex setup.
    public internal(set) var selectedModel: String?
    /// Managed Codex operation currently running, if any.
    public internal(set) var action: CodexAction?
    /// Whether the active Codex operation can still be cancelled (false once restarting services).
    public internal(set) var canCancelAction = true
    /// Latest confirmation message from a Codex update, removal or model pick.
    public internal(set) var status: String?
    /// Latest error or cancellation message from a Codex operation.
    public internal(set) var why: String?
    /// Most recent failed or cancelled Codex operation offered for retry.
    public internal(set) var lastFailedAction: CodexAction?

    var task: Task<Void, Never>?

    private let host: SetupHost
    @ObservationIgnored var isBlocked: @MainActor () -> Bool = { false }
    @ObservationIgnored var showsControls: @MainActor () -> Bool = { false }
    @ObservationIgnored var onRefresh: @MainActor () async -> Void = {}
    @ObservationIgnored var onRemoved: @MainActor () async -> Void = {}
    @ObservationIgnored var onSignInRetry: @MainActor () async -> Void = {}
    @ObservationIgnored var onAgentChange: @MainActor () -> Void = {}

    init(host: SetupHost) {
        self.host = host
    }

    /// Whether a managed Codex update, removal or model operation is running.
    public var isBusy: Bool { action != nil }

    /// Clears transient feedback when starting a new AI provider pick.
    func resetForPick(isCodex: Bool) {
        status = nil
        why = nil
        lastFailedAction = nil
        if isCodex { models = [] }
    }

    /// Cancels an active managed Codex update, removal or model operation while cancellation is allowed.
    public func cancel() {
        guard canCancelAction else { return }
        task?.cancel()
    }

    /// Stops any running Codex task when the setup window closes.
    func stop() {
        task?.cancel()
        task = nil
    }

    /// Loads available models from the managed Codex installation.
    public func loadModels(quietOnEmpty: Bool = false) async {
        guard !isBlocked() else { return }
        await run(.loadingModels) { [weak self, host] in
            guard let self else { return }
            let answer: SetupHost.Ran = await host.run(["sign-in", "codex", "models"])
            if Task.isCancelled {
                fail(.loadingModels, why: "Cancelled.")
                return
            }
            if quietOnEmpty, answer.code == 0, answer.out.trimmed.isEmpty {
                models = []
                lastFailedAction = nil
                return
            }
            switch HelperRead.parse([CodexMemoryModel].self, code: answer.code, out: answer.out) {
            case .success(let loaded):
                models = loaded
                if let current = selectedModel, !loaded.contains(where: { $0.id == current }) {
                    selectedModel = nil
                }
                why = nil
                lastFailedAction = nil
            case .failure:
                failModelAction(.loadingModels, error: answer.err, fallback: "Couldn’t load models.")
            }
        }
    }

    /// Selects a supported Codex model via the CLI; preserves the prior pick on failure.
    public func selectModel(_ model: String) async {
        guard !isBlocked(), !model.trimmed.isEmpty else { return }
        let picked: String = model.trimmed
        await run(.selectingModel(picked)) { [weak self, host] in
            guard let self else { return }
            let answer: SetupHost.Ran = await host.run(["sign-in", "codex", "model", picked])
            if Task.isCancelled {
                fail(.selectingModel(picked), why: "Cancelled.")
                return
            }
            guard answer.code == 0 else {
                failModelAction(.selectingModel(picked), error: answer.err, fallback: "Model unavailable")
                return
            }
            selectedModel = picked
            status = "Model set to \(picked)."
            why = nil
            lastFailedAction = nil
        }
    }

    /// Updates the managed Codex installation and refreshes available models on success.
    public func update() async {
        guard !isBlocked() else { return }
        var succeeded: Bool = false
        await run(.updating) { [weak self, host] in
            guard let self else { return }
            var version: String = ""
            let code: Int32 = await host.stream(["sign-in", "codex", "update"]) { line in
                if line.hasPrefix("updated: ") {
                    version = String(line.dropFirst("updated: ".count)).trimmed
                }
            }
            if Task.isCancelled {
                fail(.updating, why: "Cancelled.")
                return
            }
            guard code == 0 else {
                fail(.updating, why: "Codex couldn’t update.")
                return
            }
            status = version.isEmpty ? "Codex is up to date." : "Updated Codex to \(version)."
            why = nil
            lastFailedAction = nil
            succeeded = true
            await onRefresh()
        }
        if succeeded {
            await loadModels(quietOnEmpty: true)
        }
    }

    /// Removes managed Codex binaries while preserving login and pending work.
    public func remove() async {
        guard !isBlocked() else { return }
        onAgentChange()
        await run(.removing) { [weak self, host] in
            guard let self else { return }
            let code: Int32 = await host.stream(["sign-in", "codex", "remove"]) { _ in () }
            if Task.isCancelled {
                fail(.removing, why: "Cancelled.")
                return
            }
            guard code == 0 else {
                fail(.removing, why: "Codex couldn’t be removed.")
                return
            }
            models = []
            selectedModel = nil
            status = "Codex removed. Your sign-in and pending work were kept."
            why = nil
            lastFailedAction = nil
            await onRemoved()
        }
    }

    /// Retries the most recent failed or cancelled managed Codex action.
    public func retry() async {
        guard let failed = lastFailedAction else { return }
        switch failed {
        case .signingIn:
            guard showsControls(), !isBlocked() else { return }
            await onSignInRetry()
            if showsControls() { await loadModels() }
        case .updating: await update()
        case .removing: await remove()
        case .loadingModels: await loadModels()
        case .selectingModel(let model): await selectModel(model)
        }
    }

    private func run(_ next: CodexAction, work: @escaping @MainActor () async -> Void) async {
        action = next
        canCancelAction = true
        why = nil
        if next != .loadingModels { status = nil }
        let running: Task<Void, Never> = Task { @MainActor in
            await work()
        }
        task = running
        await running.value
        task = nil
        action = nil
        canCancelAction = true
    }

    private func failModelAction(_ failed: CodexAction, error: String, fallback: String) {
        if error.trimmed == "Sign in to Codex to refresh models." {
            models = []
            status = nil
            fail(.signingIn, why: "Sign in with ChatGPT to see your models.")
        } else {
            fail(failed, why: fallback)
        }
    }

    private func fail(_ failed: CodexAction, why: String) {
        self.why = why
        lastFailedAction = failed
    }
}
