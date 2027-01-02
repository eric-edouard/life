import AppKit
import LifeAppCore
import LifeAppWire
import SwiftUI

/// Reusable AI provider choices, setup flow lines and Codex advanced controls.
/// Never wraps a `SetupPage`, so both onboarding (`AIStep`) and standalone AI accounts (`AgentsStep`) can embed it.
internal struct AIMemoryControls: View {
    private static let primaryChoiceLimit: Int = 3

    internal let setup: Setup
    internal let isAccountsPage: Bool
    @State private var moreOptions: Bool = false
    @State private var advanced: Bool = false
    @State private var pasteOpenRouterKey: Bool = false
    @State private var openRouterKeyDraft: String = ""

    private var isBlocked: Bool { setup.isAIBusy || setup.agentSignIn != nil }

    private var showsOpenRouterPrivacy: Bool {
        setup.ai == .openrouter || setup.ai == .both || (setup.ai == nil && setup.configuredEngine == "openrouter")
    }

    internal var body: some View {
        let readiness: AIReadiness? = isAccountsPage || setup.confirmingDeepSeek ? nil : setup.aiReadiness
        // With a flow the picker is already collapsed to one card, so only the full one can push a problem out of sight.
        let isProblemFirst: Bool = setup.flows["ai"] == nil && readiness?.isProblem == true
        VStack(alignment: .leading, spacing: Brand.Spacing.content) {
            if isProblemFirst, let readiness { readinessTile(readiness) }
            if setup.supervisor.info?.started == true, setup.aiDeferred == true {
                Sentence(
                    "Connecting AI can turn on agents with Full Access to your files and apps. It won’t turn on reply drafts. You can change both in Settings."
                )
            }
            cards
            if setup.confirmingDeepSeek { deepSeekDisclosureTile }
            if let flow = setup.flows["ai"] { flowTile(flow) }
            if !isProblemFirst, let readiness { readinessTile(readiness) }
            if setup.showsCodexControls {
                DisclosureGroup("Advanced settings", isExpanded: $advanced) { codexTile }
            }
            if showsOpenRouterPrivacy {
                PrivacyLine(
                    "On OpenRouter, what you send isn’t normally stored. Some models are marked “May keep a copy”. Life caps your key at $20; change it on OpenRouter any time."
                )
            }
        }
        .onChange(of: isBlocked) { _, blocked in
            if blocked { setup.confirmingDeepSeek = false }
        }
    }

    /// The answers: during active onboarding setup or DeepSeek review, collapses inactive choices so progress,
    /// browser handoffs, errors and recovery stay visible without scrolling.
    private var cards: some View {
        let chosenID: String? = setup.confirmingDeepSeek ? "openrouter" : (setup.ai?.rawValue ?? setup.configuredEngine)
        let choices: [SetupCatalog.AIPick] = setup.catalog?.aiPicks ?? []
        let activePick: SetupCatalog.AIPick? =
            if setup.confirmingDeepSeek {
                choices.first { $0.id == "openrouter" }
            } else if !isAccountsPage, setup.flows["ai"] != nil, let pickedId = setup.ai?.rawValue {
                choices.first { $0.id == pickedId }
            } else {
                nil
            }
        return VStack(alignment: .leading, spacing: Brand.Spacing.s) {
            if let activePick {
                provider(activePick, chosenID: chosenID, isCollapsed: true)
                    .disabled(true)
                if !setup.confirmingDeepSeek, !isBlocked {
                    QuietChip(words: "Change account") { setup.changeAIAccount() }
                }
            } else {
                ForEach(choices.prefix(Self.primaryChoiceLimit), id: \.id) { card in
                    provider(card, chosenID: chosenID)
                }
                if choices.count > Self.primaryChoiceLimit {
                    DisclosureGroup("More options", isExpanded: $moreOptions) {
                        VStack(spacing: Brand.Spacing.s) {
                            ForEach(choices.dropFirst(Self.primaryChoiceLimit), id: \.id) { card in
                                provider(card, chosenID: chosenID)
                            }
                        }
                    }
                }
            }
        }
        .disabled(isBlocked && activePick == nil)
        .opacity(isBlocked && activePick == nil ? Brand.Opacity.running : Brand.Opacity.opaque)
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

    @ViewBuilder
    private var codexBody: some View {
        if let action = setup.codexAction {
            HStack(spacing: Brand.Spacing.row) {
                Spinner()
                Text(busyWords(for: action)).font(Brand.sans(Brand.TextSize.line)).foregroundStyle(Brand.muted)
                Spacer(minLength: Brand.Size.none)
                if setup.canCancelCodexAction { Chip(words: "Cancel", small: true) { setup.cancelCodexAction() } }
            }
        } else {
            if !setup.codexModels.isEmpty {
                GroupHeading(words: "Available models")
                WrapLayout(spacing: Brand.Spacing.s) {
                    ForEach(setup.codexModels) { model in
                        LanguagePill(language: model.name, on: setup.selectedCodexModel == model.id) {
                            Task { await setup.selectCodexModel(model.id) }
                        }
                    }
                }
                .disabled(isBlocked)
            }
            HStack(spacing: Brand.Spacing.s) {
                Chip(words: "Update Codex", small: true) { Task { await setup.updateCodex() } }
                Chip(words: "Remove Codex", small: true) { Task { await setup.removeCodex() } }
                Chip(words: setup.codexModels.isEmpty ? "Show models" : "Refresh models", small: true) {
                    Task { await setup.loadCodexModels() }
                }
            }
            .disabled(isBlocked)
        }
    }

    @ViewBuilder
    private var codexFeedback: some View {
        if let status = setup.codexStatus {
            Text(status).font(Brand.sans(Brand.TextSize.line)).foregroundStyle(Brand.ok)
        }
        if let why = setup.codexWhy {
            HStack(spacing: Brand.Spacing.row) {
                Text(why).font(Brand.sans(Brand.TextSize.line)).foregroundStyle(Brand.flag)
                if setup.lastFailedCodexAction != nil {
                    Chip(words: setup.lastFailedCodexAction == .signingIn ? "Sign in" : "Try again", small: true) {
                        Task { await setup.retryCodexAction() }
                    }
                    .disabled(isBlocked)
                }
            }
        }
    }

    @ViewBuilder
    private func flowTile(_ flow: Flow) -> some View {
        Tile {
            if setup.needsAICommand && !setup.savesAIAfterSignIn {
                StepLine(number: 1, words: "Set up Life on this Mac", state: flow.failed ? .failed : .now)
                if let why = flow.why {
                    HStack {
                        Sentence(why)
                        Chip(words: "Try again", small: true) { Task { await setup.runFlow("ai") } }.disabled(isBlocked)
                    }
                }
            } else {
                FlowLinesView(flow: flow, cancel: flow.cancellable ? { setup.cancelFlow("ai") } : nil) {
                    Task { await setup.runFlow("ai") }
                }
                if setup.showsOpenRouterKeyFallback {
                    DisclosureGroup("Paste an API key instead", isExpanded: $pasteOpenRouterKey) {
                        VStack(alignment: .leading, spacing: Brand.Spacing.s) {
                            Sentence(
                                "If OpenRouter browser sign-in is blocked by verification, paste an API key from openrouter.ai/keys."
                            )
                            HStack(spacing: Brand.Spacing.s) {
                                SecureField("sk-or-v1-…", text: $openRouterKeyDraft)
                                    .textFieldStyle(.plain)
                                    .font(Brand.sans(Brand.TextSize.line))
                                Chip(
                                    words: setup.savingOpenRouterKey ? "Saving…" : "Use key",
                                    small: true
                                ) {
                                    let draft = openRouterKeyDraft
                                    Task {
                                        if await setup.submitOpenRouterKey(draft) {
                                            openRouterKeyDraft = ""
                                            pasteOpenRouterKey = false
                                        }
                                    }
                                }
                                .disabled(setup.savingOpenRouterKey || openRouterKeyDraft.trimmed.isEmpty)
                            }
                            if let err = setup.openRouterKeyError {
                                Text(err)
                                    .font(Brand.sans(Brand.FontSize.small))
                                    .foregroundStyle(Brand.flag)
                                    .fixedSize(horizontal: false, vertical: true)
                            }
                        }
                        .padding(.top, Brand.Spacing.xs)
                    }
                    .padding(.leading, Brand.Spacing.flowIndent)
                }
                if !isAccountsPage, setup.canDeferAISetup {
                    QuietChip(words: "Set up \(setup.aiProviderName) later") { setup.deferAISetup() }
                        .padding(.leading, Brand.Spacing.flowIndent)
                }
            }
        }
    }

    private var deepSeekDisclosureTile: some View {
        Tile {
            Text("OpenRouter runs everything, pay as you go")
                .font(Brand.sans(Brand.TextSize.line, Brand.Weight.semibold))
                .foregroundStyle(Brand.fg)
            Sentence(
                "One account and one credit for memory, voice, Ask Life and agents."
            )
            Sentence(
                "Life sets a $20 monthly spending cap on your key (adjustable on OpenRouter any time). Models that may keep a copy are marked before you choose."
            )
            HStack(spacing: Brand.Spacing.s) {
                if isAccountsPage {
                    Chip(words: "Continue with OpenRouter", small: true) {
                        setup.confirmingDeepSeek = false
                        Task { await setup.pick(.openrouter) }
                    }
                }
                QuietChip(words: "Cancel") { setup.confirmingDeepSeek = false }
            }
            .disabled(isBlocked)
        }
    }

    private func readinessTile(_ readiness: AIReadiness) -> some View {
        Tile {
            readinessRow(title: "Memory", status: readiness.memory)
            readinessRow(title: "Agents & Ask Life", status: readiness.agents)
            switch readiness.agents {
            case .memoryOnly(let note):
                Sentence(note)
                if setup.supervisor.info?.started == true {
                    Chip(words: "Set up an agent account", small: true) { setup.openAgentsFromAI() }
                        .disabled(isBlocked)
                }
            case .notReady(let note):
                Text(note)
                    .font(Brand.sans(Brand.TextSize.line))
                    .foregroundStyle(Brand.flag)
                    .fixedSize(horizontal: false, vertical: true)
                HStack(spacing: Brand.Spacing.s) {
                    if setup.supervisor.info?.started == true {
                        Chip(words: "Open AI accounts", small: true) { setup.openAgentsFromAI() }
                    }
                    QuietChip(words: "Check again") {
                        Task {
                            await setup.supervisor.refresh()
                            await setup.readAgents()
                        }
                    }
                }
                .disabled(isBlocked)
            case .ready, .checking:
                EmptyView()
            }
        }
    }

    @ViewBuilder
    private func readinessRow(title: String, status: AIReadiness.Status) -> some View {
        switch status {
        case .ready(let label):
            HStack(spacing: Brand.Spacing.s) {
                Text(title).font(Brand.sans(Brand.TextSize.line)).foregroundStyle(Brand.muted)
                Spacer(minLength: Brand.Size.none)
                Text("✓ \(label)")
                    .font(Brand.sans(Brand.TextSize.line, Brand.Weight.semibold))
                    .foregroundStyle(Brand.ok)
            }
        case .checking(let label):
            HStack(spacing: Brand.Spacing.s) {
                Text(title).font(Brand.sans(Brand.TextSize.line)).foregroundStyle(Brand.muted)
                Spacer(minLength: Brand.Size.none)
                Text(label).font(Brand.sans(Brand.TextSize.line)).foregroundStyle(Brand.muted)
            }
        case .memoryOnly:
            HStack(spacing: Brand.Spacing.s) {
                Text(title).font(Brand.sans(Brand.TextSize.line)).foregroundStyle(Brand.muted)
                Spacer(minLength: Brand.Size.none)
                Text("Memory only").font(Brand.sans(Brand.TextSize.line)).foregroundStyle(Brand.muted)
            }
        case .notReady(let detail):
            VStack(alignment: .leading, spacing: Brand.Spacing.xs) {
                HStack(spacing: Brand.Spacing.s) {
                    Text(title).font(Brand.sans(Brand.TextSize.line)).foregroundStyle(Brand.muted)
                    Spacer(minLength: Brand.Size.none)
                    Text("Not ready")
                        .font(Brand.sans(Brand.TextSize.line, Brand.Weight.semibold))
                        .foregroundStyle(Brand.flag)
                }
                // A failed setup's own line above already says why.
                if title == "Memory", detail != setup.flows["ai"]?.why {
                    Text(detail)
                        .font(Brand.sans(Brand.FontSize.small))
                        .foregroundStyle(Brand.flag)
                        .fixedSize(horizontal: false, vertical: true)
                }
            }
        }
    }

    private func provider(
        _ card: SetupCatalog.AIPick, chosenID: String?, isCollapsed: Bool = false
    ) -> some View {
        let isFreshChoice: Bool =
            !isAccountsPage && setup.supervisor.info?.started == false && setup.flows["ai"] == nil
            && !setup.confirmingDeepSeek
        let status: AICardStatus = setup.aiCardStatus(card.id)
        let isPickedFresh: Bool = isFreshChoice && setup.pendingAI?.rawValue == card.id
        return OptionCard(
            title: card.name, small: card.line, fig: card.fig.isEmpty ? nil : card.fig,
            figSmall: card.figSmall, provider: AIPick(rawValue: card.id), isChoice: isFreshChoice,
            // The one card shown after a failure can't be tapped: the line below it says how to go on.
            status: isFreshChoice || (isCollapsed && status == .setUp) ? nil : status,
            chosen: isFreshChoice ? isPickedFresh : status != .setUp
        ) {
            guard status == .setUp, let choice = AIPick(rawValue: card.id) else { return }
            advanced = false
            if choice == .openrouter {
                if setup.confirmingDeepSeek { return }
                if chosenID != "openrouter" && setup.pendingAI != .openrouter {
                    moreOptions = false
                    setup.confirmingDeepSeek = true
                    return
                }
            }
            setup.confirmingDeepSeek = false
            if isFreshChoice {
                setup.pendingAI = choice
                return
            }
            Task { await setup.pick(choice) }
        }
    }

    private func busyWords(for action: CodexAction) -> String {
        switch action {
        case .signingIn: "Waiting for ChatGPT sign-in…"
        case .updating: "Updating Codex…"
        case .removing: "Removing Codex…"
        case .loadingModels: "Loading available models…"
        case .selectingModel: "Saving model…"
        }
    }
}
