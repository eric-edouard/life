import Foundation
import LifeAppWire
import LifeWire

/// Step 3, how Life thinks: his pick, the command it starts with and the flow's lines. Its state lives on `Setup`
/// (`Setup.swift`).
extension Setup {
    public var aiAnswer: String? { flows["ai"]?.done == true ? "Continue" : nil }
    public var isAIRunning: Bool { flows["ai"]?.running == true }
    /// The Mac's own language, named in English: Life writes his memory in it.
    private var memoryLanguage: String? {
        let code = Locale.current.language.languageCode?.identifier
        return code.flatMap { Locale(identifier: "en").localizedString(forLanguageCode: $0) }
            ?? catalog?.languages.first { $0.code == "en" }?.name
    }

    /// He picked how Life thinks: the flow's lines, then the command it starts with. A tap while the flow runs changes
    /// nothing, since two commands would race for the same settings.
    public func pick(_ pick: AIPick) async {
        guard flows["ai"]?.running != true else { return }
        ai = pick
        needsAICommand = true
        flows["ai"] = Flow(lines: aiLines(pick))
        await runFlow("ai")
    }

    public var hasInvalidPhone: Bool { PhoneNumber.isInvalid(phone) }

    /// The command a pick runs, from what the helper says now: `ai` once Life runs, else `init` with his name,
    /// his email, optional phone and the Mac's language.
    public var aiCommand: [String]? {
        guard let ai else { return nil }
        if supervisor.info?.started == true { return ["ai", ai.rawValue] }
        guard let memoryLanguage else { return nil }
        let normalized = PhoneNumber.cleaned(phone)
        let phoneArgs = !normalized.isEmpty && !hasInvalidPhone ? ["--phone", normalized] : []
        return ["init", "--name", name, "--engine", ai.rawValue, "--language", memoryLanguage]
            + (email.trimmed.isEmpty ? [] : ["--email", email.trimmed])
            + phoneArgs
    }

    /// Step 3's lines, in the design's order: Claude found or installed and signed in, then OpenRouter's key, its credits
    /// and a first word with DeepSeek. A failed line stops the flow until its fix runs it again.
    private func aiLines(_ pick: AIPick) -> [FlowLine] {
        if pick == .codexCLI {
            return [
                FlowLine(
                    text: "Sign in to ChatGPT for agents and memory", wait: "Waiting for both sign-ins…",
                    why: "Codex couldn’t confirm both sign-ins.", fix: "Try again"
                ) { [host] in
                    let code: Int32 = await host.stream(["sign-in", "codex"]) { _ in () }
                    return code == 0 ? .done : .failed(nil)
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
                text: "Claude Code, found on this Mac", wait: "Checking…", why: "Claude Code didn't install.",
                fix: "Try again"
            ) { [weak self, host] in
                let code = await host.stream(["sign-in", "claude", "install"]) { line in
                    if line == "installing" {
                        self?.reword("ai", at: 0, text: "Install Claude Code", wait: "Installing…")
                    }
                }
                return code == 0 ? .done : .failed(nil)
            },
            FlowLine(
                text: "Sign in to Claude", wait: "Waiting for you to sign in…",
                why: "You didn't finish signing in to Claude.", fix: "Try again"
            ) { [host] in
                let code = await host.stream(["sign-in", "claude"]) { _ in }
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
                fix: "Try again"
            ) { [weak self] in
                guard let self else { return .failed(nil) }
                for _ in 0..<40 {
                    await self.supervisor.refreshIntegrations()
                    if self.aiIntegration?.state == .working { return .done }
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
}
