import AppKit
import LifeAppCore
import LifeAppWire
import SwiftUI

/// Step 4, his languages: the pills, then — only when this Mac can't do it alone — what ElevenLabs takes and its key.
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
            Part(at: 3) { eleven }
            if let why = setup.languageWhy {
                Text(why).font(Brand.sans(Brand.TextSize.line)).foregroundStyle(Brand.flag)
            }
        }
        .task(id: [setup.mac.map { String($0.capable) } ?? ""] + setup.langs.sorted()) {
            await setup.readLanguageMode()
        }
    }

    /// What hears his voice: this Mac alone (no ElevenLabs key needed), ElevenLabs for Thai (`speech`), or ElevenLabs
    /// whole when this Mac can't hear speech itself or Other is ticked (`scribe`).
    @ViewBuilder private var eleven: some View {
        let elsewhere = setup.hearsElsewhere.joined(separator: ", ")
        let local = setup.languageMode == .local
        let scribeAll = setup.languageMode == .scribe
        Tile {
            if setup.languageReadFailure != nil {
                Chip(words: "Try again") { Task { await setup.retryLanguages() } }
            } else if setup.languageMode == nil || setup.modeLanguages != setup.langs {
                Sentence("Checking…")
            } else {
                if local {
                    Sentence("All heard on this Mac.")
                } else if !scribeAll {
                    Sentence(
                        Text(elsewhere).font(Brand.sans(Brand.TextSize.body, Brand.Weight.bold))
                            + Text(" is heard by ElevenLabs; the rest on this Mac."))
                } else if setup.mac?.capable == true {
                    Sentence("ElevenLabs hears your voice because Other languages are outside local speech.")
                } else {
                    Sentence("ElevenLabs hears your voice for this Mac.")
                }
                if local {
                    if setup.isStartingVoice {
                        HStack(spacing: Brand.Spacing.s) {
                            Spinner()
                            Text("Starting speech processing…").font(Brand.sans(Brand.TextSize.line)).foregroundStyle(
                                Brand.muted)
                        }
                    } else {
                        Chip(words: "Skip — I don't have a pendant") { setup.advance() }
                    }
                } else {
                    LabeledValue(value: "$0.20 an hour heard") { Text("Paid to ElevenLabs") }
                    elevenKey
                }
                PrivacyLine(
                    local
                        ? "Your pendant's words are heard on this Mac. Nothing leaves it."
                        : !scribeAll
                            ? "Only the parts in \(elsewhere) go to ElevenLabs, on your account. A few hours a month are free."
                            : "Only your recordings go to ElevenLabs, on your account. A few hours a month are free.")
            }
        }
    }

    @ViewBuilder private var elevenKey: some View {
        if setup.voiceKeySet {
            FlowLinesView(flow: setup.elevenDone) {}
        } else if let flow = setup.flows["voice"] {
            FlowLinesView(flow: flow) { Task { await setup.runFlow("voice") } }
            if flow.done {
                OpenedInBrowser(page: Setup.elevenLabsKeys)
                keyField
            }
        } else {
            HStack(spacing: Brand.Spacing.row) {
                Chip(words: "Set up ElevenLabs") { Task { await setup.setUpElevenLabs() } }
                Chip(words: "Skip for now") { setup.advance() }
            }
        }
    }

    /// The field the key goes in, and the chip that keeps it: their page makes it, he pastes it here.
    private var keyField: some View {
        VStack(alignment: .leading, spacing: Brand.Spacing.s) {
            Field(label: "Paste your key here", text: $setup.elevenKey, secure: true)
            HStack(spacing: Brand.Spacing.row) {
                Chip(words: "Save") { Task { await setup.saveElevenLabsKey() } }
                Chip(words: "Skip for now") { setup.advance() }
                if let why = setup.elevenWhy {
                    Text(why).font(Brand.sans(Brand.TextSize.line)).foregroundStyle(Brand.flag)
                }
            }
        }
    }
}
