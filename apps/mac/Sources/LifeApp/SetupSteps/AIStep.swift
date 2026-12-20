import AppKit
import LifeAppCore
import LifeAppWire
import SwiftUI

/// Step 3, how Life thinks: cards that each say where his words go, then the lines that make the choice real.
struct AIStep: View {
    private static let codexPartIndex: Int = 4

    let setup: Setup
    @State private var moreOptions = false
    @State private var advanced = false

    var body: some View {
        SetupPage(setup: setup, answer: setup.aiAnswer, act: { setup.advance() }) {
            Part(at: 0) { Question("Which account do you want to use?") }
            Part(at: 1) {
                Lead(
                    "Your agents send work and context to the ChatGPT or Claude subscription you choose here unless you’ve already picked an agent account. DeepSeek alone is for memory only."
                )
            }
            Part(at: 2) { cards }
            if let flow = setup.flows["ai"] {
                Part(at: 3) {
                    Tile {
                        if setup.needsAICommand {
                            StepLine(number: 1, words: "Set up Life on this Mac", state: flow.failed ? .failed : .now)
                            if let why = flow.why {
                                HStack {
                                    Sentence(why)
                                    Chip(words: "Try again", small: true) { runFlow() }
                                }
                            }
                        } else {
                            FlowLinesView(
                                flow: flow,
                                cancel: flow.cancellable ? { setup.cancelFlow("ai") } : nil
                            ) { runFlow() }
                        }
                    }
                }
            }
            if setup.showsCodexControls {
                Part(at: Self.codexPartIndex) {
                    DisclosureGroup("Advanced settings", isExpanded: $advanced) { codexTile }
                }
            }
            if setup.ai == .openrouter || setup.ai == .both {
                Part(at: 4) {
                    PrivacyLine(
                        "OpenRouter keeps no copy, and Life only uses providers that promise to keep nothing (zero data retention). Life caps your key at $20; change it on OpenRouter any time."
                    )
                }
            }
        }
    }

    /// The answers, dimmed and taking no tap while the flow starts the one already picked.
    private var cards: some View {
        let running = setup.isAIRunning || setup.isCodexBusy
        return VStack(spacing: Brand.Spacing.s) {
            let choices = setup.catalog?.aiPicks ?? []
            ForEach(choices.prefix(2), id: \.id) { card in provider(card) }
            if choices.count > 2 {
                DisclosureGroup("More options", isExpanded: $moreOptions) {
                    VStack(spacing: Brand.Spacing.s) {
                        ForEach(choices.dropFirst(2), id: \.id) { card in provider(card) }
                    }
                }
            }
        }
        .disabled(running)
        .opacity(running ? Brand.Opacity.running : Brand.Opacity.opaque)
    }

    private func provider(_ card: SetupCatalog.AIPick) -> some View {
        OptionCard(
            title: card.name, small: card.line, fig: card.fig.isEmpty ? nil : card.fig,
            figSmall: card.figSmall, provider: AIPick(rawValue: card.id), chosen: setup.ai?.rawValue == card.id
        ) {
            guard let choice = AIPick(rawValue: card.id) else { return }
            advanced = false
            pick(choice)
        }
    }

    private var codexTile: some View {
        Tile {
            codexBody
            codexFeedback
            PrivacyLine(
                setup.codexUpdateChecksEnabled
                    ? "Automatic update checks follow Settings."
                    : "Automatic update checks are off in Settings."
            )
        }
    }

    @ViewBuilder private var codexBody: some View {
        if let action = setup.codexAction {
            HStack(spacing: Brand.Spacing.row) {
                Spinner()
                Text(busyWords(for: action))
                    .font(Brand.sans(Brand.TextSize.line))
                    .foregroundStyle(Brand.muted)
                Spacer(minLength: Brand.Size.none)
                Chip(words: "Cancel", small: true) { setup.cancelCodexAction() }
            }
        } else {
            if !setup.codexModels.isEmpty {
                GroupHeading(words: "Available models")
                WrapLayout(spacing: Brand.Spacing.s) {
                    ForEach(setup.codexModels, id: \.self) { model in
                        LanguagePill(language: model, on: setup.selectedCodexModel == model) {
                            selectCodexModel(model)
                        }
                    }
                }
            }
            HStack(spacing: Brand.Spacing.s) {
                Chip(words: "Update Codex", small: true) { updateCodex() }
                Chip(words: "Remove Codex", small: true) { removeCodex() }
                Chip(words: setup.codexModels.isEmpty ? "Show models" : "Refresh models", small: true) {
                    loadCodexModels()
                }
            }
            PrivacyLine("Voice summaries use a separate ChatGPT sign-in.")
            Chip(words: "Sign in for voice summaries", small: true) { signInForVoice() }
        }
    }

    @ViewBuilder private var codexFeedback: some View {
        if let status = setup.codexStatus {
            Text(status).font(Brand.sans(Brand.TextSize.line)).foregroundStyle(Brand.ok)
        }
        if let why = setup.codexWhy {
            HStack(spacing: Brand.Spacing.row) {
                Text(why).font(Brand.sans(Brand.TextSize.line)).foregroundStyle(Brand.flag)
                if setup.lastFailedCodexAction != nil {
                    Chip(words: setup.lastFailedCodexAction == .signingIn ? "Sign in" : "Try again", small: true) {
                        retryCodexAction()
                    }
                }
            }
        }
    }

    private func runFlow() { Task { await setup.runFlow("ai") } }
    private func pick(_ pick: AIPick) { Task { await setup.pick(pick) } }
    private func loadCodexModels() { Task { await setup.loadCodexModels() } }
    private func selectCodexModel(_ model: String) { Task { await setup.selectCodexModel(model) } }
    private func updateCodex() { Task { await setup.updateCodex() } }
    private func signInForVoice() { Task { await setup.signInForVoice() } }
    private func removeCodex() { Task { await setup.removeCodex() } }
    private func retryCodexAction() { Task { await setup.retryCodexAction() } }

    private func busyWords(for action: CodexAction) -> String {
        switch action {
        case .signingIn, .signingInForVoice: "Waiting for ChatGPT sign-in…"
        case .updating: "Updating Codex…"
        case .removing: "Removing Codex…"
        case .loadingModels: "Loading available models…"
        case .selectingModel: "Saving model…"
        }
    }
}
