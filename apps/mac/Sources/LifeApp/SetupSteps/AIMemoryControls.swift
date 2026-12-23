import AppKit
import LifeAppCore
import LifeAppWire
import SwiftUI

/// Reusable AI provider choices, setup flow lines, explicit ChatGPT linking, and Codex advanced controls.
/// Never wraps a `SetupPage`, so both onboarding (`AIStep`) and standalone AI accounts (`AgentsStep`) can embed it.
internal struct AIMemoryControls: View {
    private static let primaryChoiceLimit: Int = 3

    internal let setup: Setup
    internal let showsLinkControls: Bool
    @State private var moreOptions: Bool = false
    @State private var advanced: Bool = false
    @State private var confirmingLink: Bool = false

    private var isBlocked: Bool { setup.isAIBusy || setup.agentSignIn != nil }

    private var showsLinkSection: Bool {
        showsLinkControls
            && (setup.codexScope == .linked
                || (setup.showsCodexControls && setup.codexScope == .separate)
                || setup.codexAction == .linking
                || setup.lastFailedCodexAction == .linking)
    }

    private var showsOpenRouterPrivacy: Bool {
        setup.ai == .openrouter || setup.ai == .both || (setup.ai == nil && setup.configuredEngine == "openrouter")
    }

    internal var body: some View {
        let readiness: AIReadiness? = showsLinkControls || setup.confirmingDeepSeek ? nil : setup.aiReadiness
        // With a flow the picker is already collapsed to one card, so only the full one can push a problem out of sight.
        let isProblemFirst: Bool = setup.flows["ai"] == nil && readiness?.isProblem == true
        VStack(alignment: .leading, spacing: Brand.Spacing.content) {
            if isProblemFirst, let readiness { readinessTile(readiness) }
            cards
            if setup.confirmingDeepSeek { deepSeekDisclosureTile }
            if let flow = setup.flows["ai"] { flowTile(flow) }
            if !isProblemFirst, let readiness { readinessTile(readiness) }
            if showsLinkSection { Tile { linkTileContent } }
            if setup.showsCodexControls {
                DisclosureGroup("Advanced settings", isExpanded: $advanced) { codexTile }
            }
            if showsOpenRouterPrivacy {
                PrivacyLine(
                    "OpenRouter keeps no copy, and Life only uses providers that promise to keep nothing (zero data retention). Life caps your key at $20; change it on OpenRouter any time."
                )
            }
        }
        .onChange(of: setup.codexScope) { _, scope in if scope == .linked { confirmingLink = false } }
        .onChange(of: isBlocked) { _, blocked in
            if blocked {
                confirmingLink = false
                setup.confirmingDeepSeek = false
            }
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
            } else if !showsLinkControls, setup.flows["ai"] != nil, let pickedId = setup.ai?.rawValue {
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

    @ViewBuilder
    private var linkTileContent: some View {
        if setup.codexAction == .linking {
            linkingProgressRow
        } else if setup.codexScope == .linked {
            linkedStatusBody
        } else if confirmingLink {
            linkConfirmationBody
        } else {
            separateLinkBody
        }
    }

    private var linkingProgressRow: some View {
        HStack(spacing: Brand.Spacing.row) {
            Spinner()
            Text(setup.codexProgress ?? "Linking ChatGPT login…")
                .font(Brand.sans(Brand.TextSize.line))
                .foregroundStyle(Brand.muted)
            Spacer(minLength: Brand.Size.none)
            if setup.canCancelCodexAction {
                Chip(words: "Cancel", small: true) { setup.cancelCodexAction() }
            }
        }
    }

    @ViewBuilder
    private var linkedStatusBody: some View {
        LabeledValue(value: "Linked") { Text("ChatGPT login") }
        Sentence(
            "Life’s memory, voice summaries, and your primary Codex account share one ChatGPT login. Check each account’s sign-in status above."
        )
        if setup.lastCodexFeedbackAction == .linking, let status = setup.codexStatus {
            Text(status).font(Brand.sans(Brand.TextSize.line)).foregroundStyle(Brand.ok)
        }
    }

    @ViewBuilder
    private var linkConfirmationBody: some View {
        Sentence("Use Life’s ChatGPT login for memory, voice summaries, and your primary Codex account?")
        Sentence(
            "Your primary Codex agents will run without your personal Codex instructions, skills, or settings. Existing chats will continue in new sessions with context passed along."
        )
        Sentence(
            "Life will restart its services. Signing out of the linked account signs out all three uses. Your personal Codex CLI and added accounts stay unchanged."
        )
        HStack(spacing: Brand.Spacing.s) {
            Chip(words: "Link account", small: true) {
                confirmingLink = false
                Task { await setup.linkCodex() }
            }
            QuietChip(words: "Cancel") { confirmingLink = false }
        }
        .disabled(isBlocked)
    }

    @ViewBuilder
    private var separateLinkBody: some View {
        if setup.codexScope == .separate {
            LabeledValue(value: "Separate") { Text("ChatGPT login") }
            Sentence("Life’s memory and your primary Codex account use separate logins.")
            if setup.showsCodexControls {
                Chip(words: "Link ChatGPT login", small: true) { confirmingLink = true }.disabled(isBlocked)
            }
        }
        if setup.lastCodexFeedbackAction == .linking, let why = setup.codexWhy {
            HStack(spacing: Brand.Spacing.row) {
                Text(why).font(Brand.sans(Brand.TextSize.line)).foregroundStyle(Brand.flag)
                if setup.lastFailedCodexAction == .linking {
                    Chip(words: "Try again", small: true) { Task { await setup.retryCodexAction() } }
                        .disabled(isBlocked)
                }
            }
        }
    }

    private var codexTile: some View {
        Tile {
            codexBody
            if setup.lastCodexFeedbackAction != .linking { codexFeedback }
            PrivacyLine(
                setup.codexUpdateChecksEnabled
                    ? "Automatic update checks follow Settings."
                    : "Automatic update checks are off in Settings."
            )
        }
    }

    @ViewBuilder
    private var codexBody: some View {
        if let action = setup.codexAction, action != .linking {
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
            if setup.codexScope == .linked {
                PrivacyLine("Voice summaries share Life’s ChatGPT login.")
            } else {
                PrivacyLine("Voice summaries use a separate ChatGPT sign-in.")
                Chip(words: "Sign in for voice summaries", small: true) { Task { await setup.signInForVoice() } }
                    .disabled(isBlocked)
            }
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
                if !showsLinkControls, setup.canDeferAISetup {
                    QuietChip(words: "Set up \(setup.aiProviderName) later") { setup.advance() }
                        .padding(.leading, Brand.Spacing.flowIndent)
                }
            }
        }
    }

    private var deepSeekDisclosureTile: some View {
        Tile {
            Text("DeepSeek covers memory only")
                .font(Brand.sans(Brand.TextSize.line, Brand.Weight.semibold))
                .foregroundStyle(Brand.fg)
            Sentence(
                "Ask Life and agents need a separate agent account, which you can add in AI accounts any time without a second subscription."
            )
            Sentence(
                "Typical usage is $5 to $20 a month billed through OpenRouter. Separately, Life sets a $20 spending cap on your key (adjustable on OpenRouter any time) and uses zero data retention providers only."
            )
            HStack(spacing: Brand.Spacing.s) {
                if showsLinkControls {
                    Chip(words: "Continue with DeepSeek", small: true) {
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
        let status: AICardStatus = setup.aiCardStatus(card.id)
        return OptionCard(
            title: card.name, small: card.line, fig: card.fig.isEmpty ? nil : card.fig,
            figSmall: card.figSmall, provider: AIPick(rawValue: card.id), isChoice: false,
            // The one card shown after a failure can't be tapped: the line below it says how to go on.
            status: isCollapsed && status == .setUp ? nil : status, chosen: status != .setUp
        ) {
            guard status == .setUp, let choice = AIPick(rawValue: card.id) else { return }
            advanced = false
            confirmingLink = false
            if choice == .openrouter {
                if setup.confirmingDeepSeek { return }
                if chosenID != "openrouter" {
                    moreOptions = false
                    setup.confirmingDeepSeek = true
                    return
                }
            }
            setup.confirmingDeepSeek = false
            Task { await setup.pick(choice) }
        }
    }

    private func busyWords(for action: CodexAction) -> String {
        switch action {
        case .linking: setup.codexProgress ?? "Linking ChatGPT login…"
        case .signingIn, .signingInForVoice: "Waiting for ChatGPT sign-in…"
        case .updating: "Updating Codex…"
        case .removing: "Removing Codex…"
        case .loadingModels: "Loading available models…"
        case .selectingModel: "Saving model…"
        }
    }
}
