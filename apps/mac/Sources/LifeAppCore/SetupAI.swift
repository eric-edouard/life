import Foundation
import LifeAppWire
import LifeWire

/// Independent verified readiness for Memory and Agents/Ask Life on `AIStep`.
public struct AIReadiness: Equatable, Sendable {
    public enum Status: Equatable, Sendable {
        case ready(String)
        case checking(String)
        case memoryOnly(String)
        case notReady(String)
    }

    public let memory: Status
    public let agents: Status

    public init(memory: Status, agents: Status) {
        self.memory = memory
        self.agents = agents
    }

    /// Whether memory or agents need something done before they work.
    public var isProblem: Bool {
        for status in [memory, agents] { if case .notReady = status { return true } }
        return false
    }
}

/// What an AI card says beside its name: what a tap does, or where that account stands.
public enum AICardStatus: String, Sendable {
    case inUse = "In use"
    case setUp = "Set up"
    case settingUp = "Setting up"
}

/// Step 3, how Life thinks: his pick, the command it starts with and the flow's lines. Its state lives on `Setup`
/// (`Setup.swift`).
extension Setup {
    /// Whether onboarding is collecting the initial AI provider and agent-access choice before `init`.
    public var isChoosingFreshAI: Bool {
        supervisor.info?.started == false && flows["ai"] == nil && !confirmingDeepSeek
            && !deferringAI && !checkingForMove && moveOffer == nil
    }

    /// Whether the fresh onboarding primary button can start `init` with both an access choice and an AI provider.
    public var canCommitFreshAI: Bool {
        isChoosingFreshAI && agentAccess != nil && pendingAI != nil && !isAIBusy && agentSignIn == nil
    }

    public var aiAnswer: String? {
        guard !isAIBusy, agentSignIn == nil else { return nil }
        if confirmingDeepSeek { return "Continue with OpenRouter" }
        if flows["ai"]?.done == true { return "Continue" }
        if isChoosingFreshAI {
            switch agentAccess {
            case .full: return "Allow Full Access"
            case .ask: return "Use Ask me first"
            case nil: return "Choose one"
            }
        }
        if supervisor.info?.started == true, flows["ai"] == nil || flows["ai"]?.failed == true, isSavedAIWorking {
            return "Continue"
        }
        return nil
    }

    /// The new pick isn't saved, and the AI before it is still the one Life uses.
    private var isKeepingAI: Bool { needsAICommand && savesAIAfterSignIn }

    /// The server says the AI Life uses works. Until a new pick is saved, that is the AI before it, which counts only
    /// when Life keeps it.
    private var isSavedAIWorking: Bool { aiIntegration?.state == .working && (!needsAICommand || savesAIAfterSignIn) }

    /// Memory works on the pick he saved: a sign-in or a payment that landed after its failure, whose old words must go.
    /// DeepSeek's needs its credits seen, and says nothing of Claude's sign-in: the first two lines of "Claude and
    /// DeepSeek".
    func settleFailedAI() {
        guard !needsAICommand, let flow = flows["ai"], flow.failed, !flow.running, supervisor.info?.started == true,
            isSavedAIWorking, creditsDone || (ai != .openrouter && ai != .both), ai != .both || flow.at >= 2
        else { return }
        flow.why = nil
        flow.at = flow.lines.count
    }

    /// Where a provider's card stands. A setup that failed or was cancelled leaves `ai` set, so only a finished flow or a
    /// saved engine that works reads "In use".
    public func aiCardStatus(_ id: String) -> AICardStatus {
        if ai?.rawValue == id {
            if isAIRunning { return .settingUp }
            return flows["ai"]?.done == true && aiIntegration?.state != .broken ? .inUse : .setUp
        }
        // Until the new pick's own command worked, the saved engine is still the one Life uses.
        let isSavedEngine = configuredEngine == id && (ai == nil || needsAICommand)
        return isSavedEngine && aiIntegration?.state == .working ? .inUse : .setUp
    }

    /// Whether the OpenRouter browser sign-in line is active or failed, so manual API-key paste fallback should appear.
    public var showsOpenRouterKeyFallback: Bool {
        guard let flow = flows["ai"], ai == .openrouter || ai == .both else { return false }
        let openRouterLineIndex = ai == .both ? 2 : 0
        return flow.at == openRouterLineIndex && !flow.done
    }

    /// Saves a manually pasted OpenRouter API key (fallback when browser sign-in hits Cloudflare/Clerk verification)
    /// and advances the AI flow past the browser sign-in step.
    @discardableResult
    public func submitOpenRouterKey(_ rawKey: String) async -> Bool {
        let key = rawKey.trimmed
        guard !key.isEmpty, !savingOpenRouterKey else { return false }
        savingOpenRouterKey = true
        openRouterKeyError = nil
        defer { savingOpenRouterKey = false }
        let ran = await host.run(["sign-in", "openrouter", "key", "--stdin"], input: "\(key)\n")
        guard ran.code == 0 else {
            openRouterKeyError =
                ran.out.trimmed.isEmpty
                ? "Enter a valid OpenRouter API key starting with sk-or-."
                : ran.out.trimmed
            return false
        }
        let previousTask = flowTasks["ai"]
        cancelFlow("ai")
        await previousTask?.value
        await supervisor.restart()
        if let flow = flows["ai"] {
            let openRouterLineIndex = ai == .both ? 2 : 0
            if flow.at <= openRouterLineIndex {
                flow.at = openRouterLineIndex + 1
            }
            flow.why = nil
            flow.opened = nil
            flow.running = false
            await runFlow("ai")
        }
        return true
    }

    /// Returns to the provider list when no AI or agent work is currently running.
    public func changeAIAccount() {
        guard !isAIBusy, agentSignIn == nil else { return }
        flows["ai"] = nil
        ai = nil
        pendingAI = nil
        needsAICommand = false
        confirmingDeepSeek = false
    }
    public var isAIRunning: Bool { flows["ai"]?.running == true }
    /// Whether any AI provider, Codex, or agent account change is currently running.
    public var isAIBusy: Bool { deferringAI || isAIRunning || isCodexBusy || isAskingAgents }
    /// Whether an unfinished or failed provider sign-in after `init` can be deferred without repeating `init`.
    public var canDeferAISetup: Bool {
        supervisor.info?.started == true && !isAIBusy && agentSignIn == nil && !confirmingDeepSeek
            && (!needsAICommand || savesAIAfterSignIn) && !isSavedAIWorking
            && (flows["ai"]?.failed == true || (flows["ai"] == nil && !isDeliberatelyDeferredAI))
    }

    /// Deliberately defers AI setup after `init` already succeeded, going on without repeating `init`.
    public func deferAISetup() {
        guard canDeferAISetup else { return }
        aiDeferred = true
        host.defaults.set(true, forKey: Self.aiDeferredInSetup)
        if explicit == nil && !inSourceFlow {
            keep(.computerScreen)
        } else {
            advance()
        }
    }
    /// Short display name for the currently picked AI provider (used for `"Set up <Provider> later"`).
    public var aiProviderName: String {
        catalog?.aiPicks.first { $0.id == ai?.rawValue }?.name ?? "AI"
    }
    /// Whether the AI step should show Codex update, removal and model controls.
    public var showsCodexControls: Bool {
        if let ai { return ai == .codexCLI && flows["ai"]?.done == true && !isAIRunning }
        return configuredEngine == "codex"
    }
    /// Independent verified readiness of Memory and Agents/Ask Life once a provider setup completes or on return.
    public var aiReadiness: AIReadiness? {
        guard !isAIRunning else { return nil }
        let flow = flows["ai"]
        // A change that didn't end in a sign-in: Life still runs on the AI before it.
        let picked = isKeepingAI ? nil : ai?.rawValue
        let engine = picked ?? (supervisor.info?.started == true ? configuredEngine : nil)
        guard let engine, flow?.done == true || flow?.failed == true || supervisor.info?.started == true else {
            return nil
        }
        return AIReadiness(
            memory: memoryReadiness(engine: engine, flow: isKeepingAI ? nil : flow),
            agents: agentReadiness(engine: engine)
        )
    }

    private func memoryReadiness(engine: String, flow: Flow?) -> AIReadiness.Status {
        let providerLabel =
            supervisor.info?.aiOverview?.memory.provider
            ?? catalog?.aiPicks.first { $0.id == engine }?.name
            ?? engine
        // A payment or sign-in that lands after the failure is the newer truth.
        if let flow, flow.failed, !isSavedAIWorking {
            return .notReady(flow.why ?? "Memory sign-in did not finish.")
        }
        // Never signed in, it waits on him; just signed in, the server's own check can still be a minute old.
        if let integration = aiIntegration,
            integration.state == .broken || (integration.state == .waitingOnUser && flow?.done != true)
        {
            return .notReady(integration.why ?? "\(providerLabel) needs attention for memory.")
        }
        if let memory = supervisor.info?.aiOverview?.memory, memory.isPausedReserve == true {
            return .notReady(memory.status ?? "\(providerLabel) memory quota is paused.")
        }
        if aiIntegration?.state == .working || flow?.done == true {
            return .ready(providerLabel)
        }
        return .checking("Checking \(providerLabel)…")
    }

    /// The agent service reads T3's catalog every 30 seconds: an older one says T3 stopped answering.
    private static let catalogFreshSeconds: TimeInterval = 5 * 60

    /// Whether the overview's T3 catalog is fresh enough to say what is ready.
    private static func isCatalogRead(_ overview: AIAccountsOverview?) -> Bool {
        guard let overview, let choicesAt = overview.choicesAt,
            let at = AgentAccount.parseISO8601(overview.at), let read = AgentAccount.parseISO8601(choicesAt)
        else { return false }
        return at.timeIntervalSince(read) < catalogFreshSeconds
    }

    /// Ready only on what was read: T3's own row for the account Ask Life runs on, else T3's catalog while it is
    /// fresh, which lists ready accounts alone.
    private func agentReadiness(engine: String) -> AIReadiness.Status {
        let overview = supervisor.info?.aiOverview
        let askLife = overview?.askLife
        let status = askLife?.status ?? overview?.agents.status
        if let askLife, askLife.source == .unset, askLife.effective == "Off" {
            return .notReady(status ?? askLife.configured)
        }
        let followsPick =
            askLife?.source == .custom || askLife?.source == .inheritedAgents || askLife?.source == .handOver
        let hasNoAccount = askLife?.hasNoAccount == true || (!followsPick && overview?.agents.hasNoAccount == true)
        if askLife?.source == .memoryOnly {
            return .memoryOnly("OpenRouter is set for memory only. Choose an account in AI accounts for Ask Life.")
        }
        let setupId: String? =
            followsPick ? nil : (engine == "openrouter" ? "pi" : engine == "codex" ? "codex" : "claudeAgent")
        let expectedId = askLife?.instanceId ?? setupId
        let row = agents?.first { $0.instanceId == expectedId }
        if let row, !(row.enabled && row.signedIn && row.ready) {
            if !row.enabled {
                return .notReady("\(row.label) is turned off for agents. Open AI accounts to turn it on.")
            }
            if row.canSignIn {
                return .notReady("Sign in to \(row.label) in AI accounts so Ask Life can run.")
            }
            // Not signed in and no sign-in offered: its state is unread, not a sign-out.
            if !row.signedIn {
                return .notReady("Life couldn’t confirm \(row.label) is ready. Check it in AI accounts.")
            }
            return .notReady(row.note ?? "\(row.label) is not ready for agents yet.")
        }
        if let status { return .notReady(status) }
        let isCatalogRead = Self.isCatalogRead(overview)
        if let askLife, !hasNoAccount, row != nil || isCatalogRead {
            return .ready(askLife.effective)
        }
        if let row { return .ready(row.label) }
        if agents == nil, let why = agentsWhy { return .notReady(why) }
        if agents == nil, !isCatalogRead { return .checking("Checking agent account…") }
        return .notReady("No ready agent account found yet. Open AI accounts to check status.")
    }
    /// Whether a managed Codex update, removal or model operation is running.
    public var isCodexBusy: Bool { codexAction != nil }
    /// Existing `settings.updateChecks` switch, surfaced from `life app`.
    public var codexUpdateChecksEnabled: Bool { supervisor.info?.updateChecks ?? true }
    /// The Mac's own language, named in English: Life writes his memory in it.
    private var memoryLanguage: String? {
        let code = Locale.current.language.languageCode?.identifier
        return code.flatMap { Locale(identifier: "en").localizedString(forLanguageCode: $0) }
            ?? catalog?.languages.first { $0.code == "en" }?.name
    }

    /// He picked how Life thinks: the flow's lines, then the command it starts with. A tap while another AI or agent
    /// operation runs changes nothing, since concurrent commands would race for the same settings or services.
    public func pick(_ pick: AIPick) async {
        guard !isAIBusy, agentSignIn == nil, !checkingForMove, moveOffer == nil else { return }
        if supervisor.info?.started != true, !hasMatchingIdentityConfirmation {
            explicit = nil
            keep(.ai)
            return
        }
        confirmingDeepSeek = false
        pendingAI = nil
        agentChanges += 1
        ai = pick
        needsAICommand = true
        // "Claude and DeepSeek" always changes what agents use, even over DeepSeek.
        savesAIAfterSignIn =
            hasAIToKeep && (pick == .both || configuredEngine != pick.rawValue)
        codexStatus = nil
        codexWhy = nil
        lastFailedCodexAction = nil
        if pick == .codexCLI {
            codexModels = []
        }
        // Every pick can be cancelled: a sign-in left in a browser, or credits he won't add, never holds the cards.
        flows["ai"] = Flow(lines: aiLines(pick), cancellable: true)
        await runFlow("ai")
    }

    public var hasInvalidPhone: Bool { PhoneNumber.isInvalid(phone) }

    /// The command a pick runs, from what the helper says now: `ai` once Life runs, else `init` with his name,
    /// his email, optional phone, explicit always-on choice and the Mac's language.
    public var aiCommand: [String]? {
        guard let ai else { return nil }
        if supervisor.info?.started == true { return ["ai", ai.rawValue] }
        return initialCommand(engine: ai.rawValue)
    }

    private func initialCommand(engine: String) -> [String]? {
        guard hasMatchingIdentityConfirmation, let identity = confirmedIdentity, let memoryLanguage
        else { return nil }
        guard !identity.name.isEmpty, !hasInvalidPhone else { return nil }
        let phoneArgs =
            !identity.phone.isEmpty && !PhoneNumber.isInvalid(identity.phone) ? ["--phone", identity.phone] : []
        let accessArgs =
            engine != "later" ? (agentAccess.map { ["--agent-access", $0.rawValue] } ?? []) : []
        return [
            "init", "--name", identity.name, "--engine", engine, "--language", memoryLanguage,
            "--never-sleep", "false",
        ]
            + accessArgs
            + (engine != "later" && !draftReplies ? ["--draft-replies", "false"] : [])
            + (identity.email.isEmpty ? [] : ["--email", identity.email])
            + phoneArgs
    }

    public var canStartWithoutAI: Bool {
        step == .ai && supervisor.info?.started == false && hasMatchingIdentityConfirmation
            && !isAIBusy && ai == nil && agentSignIn == nil && !confirmingDeepSeek
            && !checkingForMove && moveOffer == nil
    }

    public func startWithoutAI() async {
        guard canStartWithoutAI, let command = initialCommand(engine: "later") else { return }
        deferringAI = true
        defer { deferringAI = false }
        deferAIWhy = nil
        // Record the first post-init destination before dispatching fresh init; ignored until started == true.
        host.defaults.set(SetupStep.computerScreen.rawValue, forKey: Self.keptStep)
        let result = await host.run(command)
        if result.code == 0 {
            aiDeferred = true
            host.defaults.set(true, forKey: Self.aiDeferredInSetup)
            await supervisor.restart()
        }
        await refresh()
        guard result.code == 0, supervisor.info?.started == true else {
            deferAIWhy = "Life couldn’t confirm setup. Check your setup and try again."
            return
        }
        confirmedIdentity = nil
        explicit = nil
        inSourceFlow = false
        if step == .ai { advance() }
    }

    /// Step 3's lines, in the design's order: Claude found or installed and signed in, then OpenRouter's key, its credits
    /// and a first word with DeepSeek. A failed line stops the flow until its fix runs it again.
    private func aiLines(_ pick: AIPick) -> [FlowLine] {
        if pick == .codexCLI {
            let title = "Sign in with ChatGPT"
            return [
                FlowLine(
                    text: title, wait: "Checking Codex…",
                    why: "ChatGPT sign-in didn’t finish.", fix: "Try again"
                ) { [weak self, host] in
                    self?.flows["ai"]?.cancellable = true
                    self?.reword("ai", at: 0, text: title, wait: "Checking Codex…")
                    let code = await host.stream(["sign-in", "codex"]) { line in
                        switch line {
                        case "installing": self?.reword("ai", at: 0, text: title, wait: "Installing Codex…")
                        case "reused":
                            self?.reword("ai", at: 0, text: "Using your signed-in ChatGPT account", wait: "Verified")
                        case "signing-in": self?.reword("ai", at: 0, text: title, wait: "Waiting for sign-in…")
                        default: break
                        }
                    }
                    guard !Task.isCancelled else { return .failed(nil) }
                    host.activate()
                    guard code == 0 else { return .failed(nil) }
                    await self?.readAgents()
                    // Model discovery probes each candidate. Only run it when someone asks for options.
                    return .done
                }
            ]
        }
        var lines: [FlowLine] = []
        if pick != .openrouter { lines += claudeLines() }
        if pick != .claude { lines += openRouterLines() }
        return lines
    }

    /// Claude Code, on this Mac or installed here, then his own sign-in: the helper's `sign-in` commands do both, so the
    /// app only reads their lines.
    private func claudeLines() -> [FlowLine] {
        [
            FlowLine(
                text: "Check Claude Code", wait: "Checking…", why: "Claude Code didn't install.",
                fix: "Try again"
            ) { [weak self, host] in
                var didInstall = false
                let code = await host.stream(["sign-in", "claude", "install"]) { line in
                    if line == "installing" {
                        didInstall = true
                        self?.reword("ai", at: 0, text: "Install Claude Code", wait: "Installing…")
                    }
                }
                if code == 0 && !didInstall {
                    self?.reword("ai", at: 0, text: "Claude Code is ready", wait: "")
                }
                return code == 0 ? .done : .failed(nil)
            },
            FlowLine(
                text: "Sign in to Claude", wait: "Waiting for you to sign in…",
                why: "You didn't finish signing in to Claude.", fix: "Try again"
            ) { [weak self, host] in
                // Claude Code's own sign-in page, handed on by the helper: Life opens it, and again on his tap.
                let code = await host.stream(["sign-in", "claude"]) { line in
                    if line == "reused" {
                        self?.reword("ai", at: 1, text: "Using your signed-in Claude account", wait: "Verified")
                        return
                    }
                    guard line.hasPrefix("open: "), let page = URL(string: String(line.dropFirst(6))) else { return }
                    self?.open(page, in: "ai")
                }
                if !Task.isCancelled { self?.host.activate() }
                return code == 0 ? .done : .failed(nil)
            },
        ]
    }

    /// OpenRouter's key and its $10 of credits, then the first word DeepSeek answers: the flow that makes a memory possible.
    private func openRouterLines() -> [FlowLine] {
        [
            FlowLine(
                text: "Sign in to OpenRouter, or make an account",
                wait: "Waiting for you to allow Life…",
                why: "You didn't allow Life on OpenRouter.", fix: "Try again"
            ) { [weak self] in
                guard let self else { return .failed(nil) }
                let code = await self.host.stream(["sign-in", "openrouter"]) { line in
                    guard line.hasPrefix("open: "), let page = URL(string: String(line.dropFirst(6))) else { return }
                    self.open(page, in: "ai")
                }
                guard code == 0 else { return .failed(nil) }
                // Back he comes, from the browser he allowed Life in.
                self.host.activate()
                await self.supervisor.restart()
                return .done
            },
            FlowLine(
                text: "Add $10 of credits to start", wait: "Waiting for your credits…",
                why: "No credits yet: the payment didn't go through.", fix: "Open the payment again"
            ) { [weak self] in
                guard let self else { return .failed(nil) }
                self.open(Setup.page("https://openrouter.ai/settings/credits"), in: "ai")
                // Until OpenRouter is Life's AI, its integration says nothing of the credits.
                if self.isKeepingAI {
                    guard await self.host.stream(["sign-in", "openrouter", "credits"], { _ in }) == 0 else {
                        return .failed(nil)
                    }
                    self.host.activate()
                    return .done
                }
                // The balance decides, read every few seconds for ten minutes; Life comes back to the front once it's in.
                for _ in 0..<200 {
                    await self.supervisor.refresh()
                    if self.creditsDone {
                        self.host.activate()
                        return .done
                    }
                    do { try await self.host.sleep(.seconds(3)) } catch { return .failed(nil) }
                }
                return .failed(nil)
            },
            FlowLine(
                text: "A first word with DeepSeek", wait: "Asking…", why: "DeepSeek didn't answer yet.",
                fix: "Try again", needsSavedAI: true
            ) { [weak self] in
                guard let self else { return .failed(nil) }
                for _ in 0..<40 {
                    await self.supervisor.refreshIntegrations()
                    // Only OpenRouter has credits: never the word of the AI before it.
                    if self.aiIntegration?.state == .working, self.creditsDone { return .done }
                    do { try await self.host.sleep(.seconds(3)) } catch { return .failed(nil) }
                }
                return .failed(nil)
            },
        ]
    }

    /// A page a line waits on, in his default browser; the flow keeps it for the link to his other browsers.
    private func open(_ page: URL, in flow: String) {
        flows[flow]?.opened = page
        host.open(page)
    }

    /// Whether Life has an AI to keep until a new one is signed in: one that waits on him was never signed in, unless all
    /// it lacks is a balance nobody could read.
    private var hasAIToKeep: Bool {
        guard supervisor.info?.started == true, aiIntegration?.state != .off else { return false }
        return aiIntegration?.state != .waitingOnUser
            || aiIntegration?.requirements.contains { $0.kind == "credits" && $0.isUnread == true } == true
    }

    /// Whether OpenRouter's credits reached Life: the AI integration's own `credits` requirement is done.
    private var creditsDone: Bool {
        aiIntegration?.requirements.contains { $0.kind == "credits" && $0.done == true } == true
    }

    /// A line whose words depend on what it found (Claude Code, there or not) says so before it goes on.
    private func reword(_ key: String, at index: Int, text: String, wait: String) {
        guard let flow = flows[key], flow.lines.indices.contains(index) else { return }
        flow.lines[index].text = text
        flow.lines[index].wait = wait
    }

    /// The AI's pick is a command of its own, run before the first line and again by that line's fix, or after the
    /// sign-in when Life already has an AI: what the helper says now decides it, not what it said when he tapped.
    /// Whether it is saved; when not, `flow` says why.
    private func saveAIPick(_ flow: Flow) async -> Bool {
        guard let command = aiCommand else {
            flow.why = "Life couldn’t read your setup choices. Choose a provider again."
            flow.running = false
            return false
        }
        if command.first == "init" {
            // Record the first post-init destination before dispatching fresh init; ignored until started == true.
            host.defaults.set(SetupStep.computerScreen.rawValue, forKey: Self.keptStep)
            host.defaults.removeObject(forKey: Self.aiDeferredInSetup)
        }
        let started: SetupHost.Ran = await host.run(command)
        // A cancel can't stop `init` once it runs: when it succeeded, "Try again" must not run it a second time.
        if started.code == 0 {
            needsAICommand = false
            configuredEngine = ai?.rawValue
            aiDeferred = nil
            host.defaults.removeObject(forKey: Self.aiDeferredInSetup)
        }
        if Task.isCancelled {
            flow.why = "Cancelled."
            flow.running = false
            return false
        }
        guard started.code == 0 else {
            flow.why =
                command.first == "init"
                ? "Life couldn’t set up its local folder. Check that you have space and permission to save files."
                : "Life couldn’t save your provider choice."
            flow.running = false
            return false
        }
        needsAICommand = false
        await supervisor.restart()
        await refresh()
        if supervisor.info?.started == true {
            confirmedIdentity = nil
        }
        return true
    }

    internal func executeFlow(_ key: String, flow: Flow) async {
        if key == "ai", needsAICommand, !savesAIAfterSignIn {
            guard await saveAIPick(flow) else { return }
        }
        while flow.at < flow.lines.count {
            if Task.isCancelled {
                flow.opened = nil
                flow.why = "Cancelled."
                flow.running = false
                return
            }
            let line: FlowLine = flow.lines[flow.at]
            let outcome: FlowLine.Outcome = await line.run()
            flow.opened = nil
            if Task.isCancelled {
                flow.why = "Cancelled."
                flow.running = false
                return
            }
            if case .failed(let why) = outcome {
                flow.why = why ?? line.why
                flow.running = false
                return
            }
            let next = flow.at + 1
            if key == "ai", needsAICommand, next == flow.lines.count || flow.lines[next].needsSavedAI {
                // He is signed in: from here there is nothing left to cancel.
                flow.cancellable = false
                let isSaved = await saveAIPick(flow)
                flow.cancellable = true
                guard isSaved else { return }
            }
            flow.at = next
        }
        flow.running = false
        if key == "ai", ai != .codexCLI {
            await supervisor.refresh()
            await readAgents()
        }
    }
}
