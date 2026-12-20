import Foundation
import LifeAppWire

/// Agent accounts: the AI accounts T3 runs his agents on, each turned on or off, signed in, out or updated through T3's
/// own calls (`life agent-service providers`, the ask on stdin so a typed key is never an argument). Life names no
/// provider: each row and each control is what T3 says of it. Its state lives on `Setup` (`Setup.swift`).
extension Setup {
    /// The accounts as T3 lists them now; a sign-in he started ends once T3 says that account is signed in. A poll's
    /// list is dropped when he asked T3 for a change while it was read, so an older list never overwrites a newer one.
    public func readAgents(isPoll: Bool = false) async {
        let changes = agentChanges
        guard let rows: [AgentAccount] = await providersAsk(ProvidersAsk("list"), isRead: true),
            !isPoll || (changes == agentChanges && !isAIBusy)
        else { return }
        // A first list after none could be read (agents were off) clears why; a tap's failure stays.
        if agents == nil { agentsWhy = nil }
        agents = rows
        if let flow = agentSignIn, rows.contains(where: { $0.instanceId == flow.instanceId && $0.signedIn }) {
            agentSignIn = nil
            host.activate()
        }
    }

    /// Reads the accounts every 3 s while the page shows, and a running sign-in's state from T3, so its page or code
    /// shows once T3 has it and a sign-in finished in his browser shows at once.
    public func followAgents() async {
        while !Task.isCancelled {
            if !isAIBusy {
                if let flow = agentSignIn {
                    let step: AgentSignIn? = await providersAsk(
                        ProvidersAsk("sign-in-state", instanceId: flow.instanceId), isRead: true)
                    // A failed read ends nothing: only a step T3 returned does.
                    if let step, agentSignIn?.instanceId == flow.instanceId { show(step, for: flow.instanceId) }
                }
                await readAgents(isPoll: true)
            }
            do { try await host.sleep(.seconds(3)) } catch { return }
        }
    }

    public func turnAgent(_ instanceId: String, on: Bool) async {
        guard agentSignIn == nil else { return }
        await ask(ProvidersAsk(on ? "enable" : "disable", instanceId: instanceId))
    }

    public func signOutAgent(_ instanceId: String) async {
        guard agentSignIn == nil else { return }
        await asking {
            let _: [AgentAccount]? = await providersAsk(ProvidersAsk("sign-out", instanceId: instanceId))
            if instanceId == "codex" { await readCodexScope() }
        }
    }

    public func updateAgent(_ instanceId: String) async {
        guard agentSignIn == nil else { return }
        await ask(ProvidersAsk("update", instanceId: instanceId))
    }

    public func installAgent(_ instanceId: String) async {
        guard agentSignIn == nil else { return }
        await ask(ProvidersAsk("install", instanceId: instanceId))
    }

    /// Another account of this one's provider: T3 makes it, and it lists as its own row to sign in.
    public func addAgentAccount(from instanceId: String) async {
        guard agentSignIn == nil else { return }
        await ask(ProvidersAsk("add-account", instanceId: instanceId))
    }

    /// An account he added, removed through T3; never a provider's own.
    public func removeAgentAccount(_ instanceId: String) async {
        guard agentSignIn == nil else { return }
        await ask(ProvidersAsk("remove-account", instanceId: instanceId))
    }

    /// Sign in: T3 starts its own sign-in, and its page opens in his browser.
    public func signInAgent(_ instanceId: String) async {
        guard agentSignIn == nil else { return }
        await asking {
            let step: AgentSignIn? = await providersAsk(ProvidersAsk("sign-in", instanceId: instanceId))
            show(step, for: instanceId)
        }
    }

    /// What he pasted from his browser, or the values he typed (a key), handed back to T3's sign-in.
    public func finishAgentSignIn(pasted: String, values: [String: String]) async {
        guard let flow = agentSignIn, let flowId = flow.step.flowId else { return }
        var ask = ProvidersAsk("finish-sign-in", instanceId: flow.instanceId, flowId: flowId)
        if flow.step.fields?.isEmpty == false {
            ask.values = values
            if let interaction = flow.step.interactionId { ask.interactionId = interaction }
        } else {
            guard !pasted.trimmed.isEmpty else { return }
            ask.callback = pasted.trimmed
        }
        await asking {
            // A refused answer (a wrong paste) ends nothing: T3's sign-in still waits for the right one.
            if let step: AgentSignIn = await providersAsk(ask) { show(step, for: flow.instanceId) }
        }
    }

    public func cancelAgentSignIn() async {
        guard let flow = agentSignIn else { return }
        agentSignIn = nil
        guard let flowId = flow.step.flowId else { return }
        await asking {
            let _: AgentSignIn? = await providersAsk(
                ProvidersAsk("cancel-sign-in", instanceId: flow.instanceId, flowId: flowId))
        }
    }

    /// The page T3 named opened again in his browser.
    public func openAgentSignInPage() {
        if let url = agentSignIn?.step.url.flatMap(URL.init(string:)) { host.open(url) }
    }

    /// A sign-in's step from T3: kept while it runs, its page opened when it names a new one.
    private func show(_ step: AgentSignIn?, for instanceId: String) {
        guard let step, !["idle", "succeeded", "cancelled", "failed"].contains(step.phase) else {
            if step?.phase == "failed" { agentsWhy = step?.message ?? "Sign-in did not finish." }
            agentSignIn = nil
            return
        }
        let isNewPage = step.url != nil && step.url != agentSignIn?.step.url
        agentSignIn = (instanceId, step)
        if isNewPage { openAgentSignInPage() }
    }

    /// One change asked of T3, then the accounts read again.
    private func ask(_ body: ProvidersAsk) async {
        await asking {
            let _: [AgentAccount]? = await providersAsk(body)
        }
    }

    private func asking(_ work: () async -> Void) async {
        guard !isAIBusy else { return }
        isAskingAgents = true
        agentChanges += 1
        // A tap starts afresh; what went wrong stays until his next one, never cleared by a read.
        agentsWhy = nil
        await work()
        isAskingAgents = false
        await readAgents()
    }

    /// One ask of `life agent-service providers`: T3's answer, or nil with why in `agentsWhy`. A failed read (the poll)
    /// says why only while no accounts show, so a passing hiccup never sits under healthy rows.
    private func providersAsk<T: Decodable>(_ body: ProvidersAsk, isRead: Bool = false) async -> T? {
        let input: String
        do { input = try HelperRead.json(body) } catch { return nil }
        let answer = await host.run(["agent-service", "providers"], input: input)
        guard answer.code == 0 else {
            if !isRead || agents == nil {
                agentsWhy = answer.err.trimmed.isEmpty ? "Life could not reach your agents." : answer.err.trimmed
            }
            return nil
        }
        switch HelperRead.parse(T.self, code: answer.code, out: answer.out) {
        case .success(let value):
            supervisor.report(nil, for: .agents)
            return value
        case .failure(let failure):
            supervisor.report(failure, for: .agents)
            return nil
        }
    }
}

extension Setup {
    /// "Done" on the agent accounts page: the window closes; nothing is left to answer.
    public func closeAgents() {
        agentSignIn = nil
        host.closeWindow()
    }
}
