import AppKit
import LifeAppCore
import LifeAppWire
import SwiftUI

/// Step 4, his languages: the pills, then — when cloud transcription is needed — the scope/destination disclosure and OpenRouter connection.
struct LangsStep: View {
    @Bindable var setup: Setup

    private func submit() { Task { await setup.submitLangs() } }

    var body: some View {
        SetupPage(
            setup: setup,
            answer: setup.langsAnswer,
            act: { submit() }
        ) {
            Part(at: 0) { Question("Which languages are spoken around you?") }
            Part(at: 1) { Lead("So Life hears your day right. Tick every one, even the occasional.") }
            Part(at: 2) {
                WrapLayout(spacing: Brand.Spacing.s) {
                    ForEach((setup.catalog?.languages ?? []).map(\.name), id: \.self) { language in
                        LanguagePill(language: language, on: setup.langs.contains(language)) { setup.toggle(language) }
                    }
                }
            }
            Part(at: 3) { transcription }
            if let why = setup.languageWhy {
                Text(why).font(Brand.sans(Brand.TextSize.line)).foregroundStyle(Brand.flag)
            }
        }
        .task { await setup.readVoiceKey() }
        .task(id: [setup.mac.map { String($0.capable) } ?? ""] + setup.langs.sorted()) {
            await setup.readLanguageMode()
        }
    }

    /// What hears his voice: this Mac alone (`local`), this Mac for the six local languages plus cloud transcription
    /// for any other identified language (`hybrid`), or whole recordings in the cloud when this Mac can't transcribe locally (`mai`).
    @ViewBuilder private var transcription: some View {
        let local = setup.languageMode == .local
        let cloudAll = setup.languageMode == .mai
        Tile {
            if setup.languageReadFailure != nil {
                Sentence("Life couldn’t check local speech support on this Mac yet.")
                HStack(spacing: Brand.Spacing.row) {
                    Chip(words: "Set up later") { setup.advance() }
                    QuietChip(words: "Skip, I don't have a pendant") { setup.advance() }
                }
            } else if setup.languageMode == nil || setup.modeLanguages != setup.langs {
                Sentence("Checking…")
            } else {
                if local {
                    Sentence("All heard on this Mac.")
                    Text(
                        "The first time, Life downloads its speech models in the background; your first recordings wait for them."
                    )
                    .font(Brand.sans(Brand.TextSize.line)).foregroundStyle(Brand.muted)
                } else if !cloudAll {
                    let localSet = Set(setup.localLanguages)
                    let cloudSelected = setup.langs.filter { !localSet.contains($0) }.sorted()
                    let cloudPrefix =
                        cloudSelected.isEmpty
                        ? "Unsupported languages"
                        : "\(cloudSelected.formatted(.list(type: .and))) and other unsupported languages"
                    let languages: String = setup.localLanguages.formatted(.list(type: .and))
                    Sentence(
                        Text(cloudPrefix).font(Brand.sans(Brand.TextSize.body, Brand.Weight.bold))
                            + Text(" use cloud transcription, even if not selected. ")
                            + Text(languages).font(Brand.sans(Brand.TextSize.body, Brand.Weight.bold))
                            + Text(" stay on this Mac.")
                    )
                } else {
                    Sentence(
                        "This Mac can't transcribe locally, so whole recordings use cloud transcription."
                    )
                }
                if local {
                    if setup.isStartingVoice {
                        HStack(spacing: Brand.Spacing.s) {
                            Spinner()
                            Text("Starting speech processing…").font(Brand.sans(Brand.TextSize.line)).foregroundStyle(
                                Brand.muted)
                        }
                    } else {
                        Chip(words: "Skip, I don't have a pendant") { setup.advance() }
                    }
                } else {
                    openRouterSection
                }
                PrivacyLine(
                    local
                        ? "Your pendant’s audio is transcribed on this Mac. No audio leaves this Mac."
                        : "Sent to Microsoft Azure via OpenRouter with zero retention required, billed by use. Vocabulary hints may include names."
                )
            }
        }
    }

    @ViewBuilder private var openRouterSection: some View {
        if setup.voiceKeySet {
            FlowLinesView(flow: setup.openRouterReady) {}
            Chip(words: "Skip, I don't have a pendant") { setup.advance() }
        } else if let flow = setup.flows["voice"] {
            FlowLinesView(flow: flow) { Task { await setup.runFlow("voice") } }
            Chip(words: "Skip, I don't have a pendant") { setup.advance() }
        } else {
            HStack(spacing: Brand.Spacing.row) {
                Chip(words: "Connect OpenRouter") { Task { await setup.connectOpenRouterForVoice() } }
                Chip(words: "Skip, I don't have a pendant") { setup.advance() }
            }
        }
    }
}
