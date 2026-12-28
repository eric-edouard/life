import Foundation
import LifeAppWire
import LifeWire

/// Step 4, his languages: what this Mac hears, voice's language mode, and OpenRouter readiness for cloud speech.
/// Its state lives on `Setup` (`Setup.swift`).
extension Setup {
    /// A page address written in the code: a typo is a programming error, caught at first use.
    public static func page(_ address: String) -> URL {
        guard let url = URL(string: address) else { preconditionFailure("bad page address \(address)") }
        return url
    }

    /// The languages local speech handles on this Mac, read from `life computer`.
    public var localLanguages: [String] {
        mac?.localLanguages ?? []
    }

    /// Recomputes only the server's language rule; hardware is read once in `start()`.
    public func readLanguageMode() async {
        let selected = langs
        languageReadID += 1
        let readID = languageReadID
        languageReadFailure = nil
        languageMode = nil
        languageWhy = nil
        guard let mac else {
            languageReadFailure = .unreachable
            languageWhy = "Life couldn't check this Mac."
            return
        }
        let result = await host.languageMode(languages: selected.sorted(), capable: mac.capable)
        guard !Task.isCancelled, langs == selected, languageReadID == readID else { return }
        switch result {
        case .success(let mode): languageMode = mode; modeLanguages = selected
        case .failure(let failure): languageReadFailure = failure; languageWhy = "Life couldn't check these languages."
        }
    }

    public var langsAnswer: String? {
        if languageReadFailure != nil { return "Try again" }
        guard !isStartingVoice, modeLanguages == langs, let mode = languageMode else { return nil }
        switch mode {
        case .local: return "Continue"
        case .hybrid: return voiceKeySet ? "Use local and cloud transcription" : nil
        case .mai: return voiceKeySet ? "Use cloud transcription" : nil
        }
    }

    public func submitLangs() async {
        if languageReadFailure != nil { await retryLanguages() } else { await startVoice() }
    }

    public func retryLanguages() async {
        if mac == nil {
            switch await host.computer() {
            case .success(let computer): mac = computer
            case .failure: break
            }
        }
        await readLanguageMode()
    }

    /// A language's pill: ticking one is the whole answer, so it is taken at once (keeping at least one ticked).
    public func toggle(_ language: String) {
        if langs.contains(language) {
            if langs.count > 1 { langs.remove(language) }
        } else {
            langs.insert(language)
        }
    }

    /// "Connect OpenRouter": runs Life's existing OpenRouter sign-in/key flow (`life sign-in openrouter`), even when
    /// AI runs on Claude or Codex without Pi.
    public func connectOpenRouterForVoice() async {
        flows["voice"] = Flow(lines: [
            FlowLine(
                text: "Sign in to OpenRouter, or make an account",
                wait: "Waiting for you to allow Life…",
                why: "You didn't allow Life on OpenRouter.",
                fix: "Try again"
            ) { [weak self] in
                guard let self else { return .failed(nil) }
                let code = await host.stream(["sign-in", "openrouter"]) { line in
                    guard line.hasPrefix("open: "), let page = URL(string: String(line.dropFirst(6))) else { return }
                    self.flows["voice"]?.opened = page
                    self.host.open(page)
                }
                guard code == 0 else { return .failed(nil) }
                host.activate()
                await readVoiceKey()
                return voiceKeySet ? .done : .failed("OpenRouter key wasn't saved.")
            }
        ])
        await runFlow("voice")
    }

    /// The languages answered: voice starts on this Mac (`life voice start`; its own words show in the menu if it can't),
    /// and the pendant becomes a source Life reads.
    public func startVoice() async {
        guard !isStartingVoice, modeLanguages == langs, let languageMode else { return }
        languageWhy = nil
        isStartingVoice = true
        defer { isStartingVoice = false }
        let names: String
        do { names = try HelperRead.json(langs.sorted()) } catch {
            languageWhy = HelperReadFailure.decode.reason; return
        }
        let saved = await host.run(["setup-languages", names, languageMode.rawValue])
        guard saved.code == 0 else {
            languageWhy = saved.err.trimmed.isEmpty ? "Life couldn't save that." : saved.err.trimmed
            return
        }
        do {
            if try await addSources(["voice"]) { await supervisor.restart() }
        } catch {
            languageWhy = error.why
            return
        }
        if let backStep = returnFromLangs {
            returnFromLangs = nil
            jump(to: backStep)
            return
        }
        // Only jump to the voice step once a pendant is paired: a paired phone alone may have no pendant.
        let hasPendant = supervisor.integrations.contains {
            $0.id == "pendant" && $0.isSwitchedOn && $0.isPendantPaired
        }
        if hasPendant, await offersVoice() { jump(to: .voice) } else { advance() }
    }

    /// Shown when an OpenRouter key is already configured and will be reused for cloud transcription.
    public var openRouterReady: Flow {
        Flow(
            lines: [
                FlowLine(text: "OpenRouter key ready (reusing your existing OpenRouter key)")
            ], at: 1)
    }
}

extension Setup {
    func refreshVoiceConfiguration() async {
        await supervisor.perform(.voiceRefresh) { await host.run(["voice", "start", "--refresh"]).code }
    }
}
