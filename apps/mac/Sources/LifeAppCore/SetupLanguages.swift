import Foundation
import LifeAppWire

/// Step 4, his languages: what this Mac hears, voice's language mode and ElevenLabs' key. Its state lives on `Setup`
/// (`Setup.swift`).
extension Setup {
    /// Where he makes his ElevenLabs key: the page the voice flow opens, and the one its link opens again.
    public static let elevenLabsKeys = page("https://elevenlabs.io/app/settings/api-keys")

    /// A page address written in the code: a typo is a programming error, caught at first use.
    public static func page(_ address: String) -> URL {
        guard let url = URL(string: address) else { preconditionFailure("bad page address \(address)") }
        return url
    }

    /// The languages local speech handles on this Mac, read from `life computer`.
    public var localLanguages: [String] {
        mac?.localLanguages ?? []
    }

    /// The languages he ticked that this Mac can't hear: what ElevenLabs hears.
    public var hearsElsewhere: [String] {
        (catalog?.languages ?? []).map(\.name).filter { langs.contains($0) && !localLanguages.contains($0) }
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
        if languageReadFailure != nil { return "Continue" }
        return isStartingVoice || modeLanguages != langs || languageMode == nil
            ? nil : (languageMode == .local || voiceKeySet ? "Continue" : nil)
    }

    public func submitLangs() async {
        if languageReadFailure != nil { advance() } else { await startVoice() }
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

    /// "Set up ElevenLabs": their API keys page in his browser, then the field where he pastes his key.
    public func setUpElevenLabs() async {
        flows["voice"] = Flow(lines: [
            FlowLine(text: "Sign in to ElevenLabs, or make an account") { [host] in
                host.open(Self.elevenLabsKeys)
                return .done
            }
        ])
        await runFlow("voice")
    }

    /// The Save chip under the key field: voice keeps the key (`voice key elevenLabsKey`, on stdin, never an argument),
    /// and its own words are the line's why when it fails.
    public func saveElevenLabsKey() async {
        let saved = await host.run(["voice", "key", "elevenLabsKey"], input: elevenKey)
        guard saved.code == 0 else {
            elevenWhy = saved.err.trimmed.isEmpty ? "That key didn't work." : saved.err.trimmed
            return
        }
        elevenWhy = nil
        elevenKey = ""
        await readVoiceKey()
    }

    /// The languages answered: voice starts on this Mac (`life voice start`; its own words show in the menu if it can't),
    /// and the pendant becomes a source Life reads.
    public func startVoice() async {
        guard !isStartingVoice, modeLanguages == langs, languageMode != nil else { return }
        languageWhy = nil
        isStartingVoice = true
        defer { isStartingVoice = false }
        let names: String
        do { names = try HelperRead.json(langs.sorted()) } catch {
            languageWhy = HelperReadFailure.decode.reason; return
        }
        let saved = await host.run(["setup-languages", names])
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
        advance()
    }

    /// The ElevenLabs lines when voice already has its key: both show done, as if he had just given it.
    public var elevenDone: Flow {
        Flow(
            lines: [
                FlowLine(text: "Sign in to ElevenLabs, or make an account"),
                FlowLine(text: "Paste your key here"),
            ], at: 2)
    }
}

extension Setup {
    func refreshVoiceConfiguration() async {
        await supervisor.perform(.voiceRefresh) { await host.run(["voice", "start", "--refresh"]).code }
    }
}
