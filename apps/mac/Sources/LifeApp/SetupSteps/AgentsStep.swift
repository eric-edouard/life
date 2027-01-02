import LifeAppCore
import LifeAppWire
import LifeWire
import SwiftUI

/// Unified AI accounts, opened from the menu or a Mac step: the agent accounts T3 lists alongside the memory provider
/// choices, explicit ChatGPT linking, and Codex advanced controls. Each agent row shows T3's words and only the controls
/// T3 says apply now; a sign-in opens its page in his browser and asks here only for what T3 asks back.
struct AgentsStep: View {
    private struct BackupDraft: Equatable {
        var instanceId: String
        var modelId: String
        var confirming: Bool
    }

    let setup: Setup
    @State private var pasted = ""
    @State private var values: [String: String] = [:]
    /// The account whose Sign out he tapped: asks once before signing out.
    @State private var signingOut: String?
    /// The added account whose Remove he tapped: asks once.
    @State private var removing: String?
    /// In-progress backup account/model selection and explicit confirmation step.
    @State private var backupDraft: BackupDraft?

    private var isRowActionBlocked: Bool { setup.isAIBusy || setup.agentAccounts.signIn != nil }

    var body: some View {
        SetupPage(setup: setup, answer: "Done", act: { setup.closeAgents() }) {
            Part(at: 0) { Question("AI accounts") }
            Part(at: 1) {
                Lead("Manage the accounts your agents run on and the account Life uses for memory.")
            }
            if let overview = setup.supervisor.info?.aiOverview {
                Part(at: 2) { overviewTile(overview) }
            }
            Part(at: 3) {
                VStack(alignment: .leading, spacing: Brand.Spacing.s) {
                    GroupHeading(
                        words: "Agent accounts",
                        note: "If you have several, pick one in Settings › AI usage › Agent AI.")
                    accounts
                    if let why = setup.agentAccounts.why {
                        Text(why).font(Brand.sans(Brand.TextSize.line)).foregroundStyle(Brand.flag)
                    }
                }
            }
            Part(at: 4) {
                VStack(alignment: .leading, spacing: Brand.Spacing.s) {
                    GroupHeading(words: "Memory and summaries")
                    AIMemoryControls(setup: setup, isAccountsPage: true)
                }
            }
            Part(at: 5) { PrivacyLine("Each account signs in on its own site. Life never stores passwords.") }
        }
        .onChange(of: isRowActionBlocked) { _, blocked in
            if blocked {
                signingOut = nil
                removing = nil
            }
        }
        .onChange(of: setup.agentAccounts.signIn != nil) { _, signingIn in
            if signingIn { backupDraft = nil }
        }
        .task {
            await setup.agentAccounts.follow()
        }
    }

    private func overviewTile(_ overview: AIAccountsOverview) -> some View {
        Tile {
            LabeledValue(value: overview.memory.provider) { Text("Memory") }
            if let memoryStatus = overview.memory.status {
                if overview.memory.isPausedReserve == true {
                    Text(memoryStatus).font(Brand.sans(Brand.TextSize.line)).foregroundStyle(Brand.flag)
                } else {
                    Sentence(memoryStatus)
                }
            }
            LabeledValue(value: overview.askLife.effective) { Text("Ask Life now runs on") }
            LabeledValue(value: overview.askLife.configured) { Text("Configured") }
            if let sw = overview.askLife.switch {
                let prefix =
                    sw.status == .failed
                    ? "Switch to \(sw.target) failed: "
                    : "Pending switch to \(sw.target): "
                Text(prefix + sw.reason)
                    .font(Brand.sans(Brand.TextSize.line))
                    .foregroundStyle(Brand.flag)
            }
            if let askStatus = overview.askLife.status {
                Text(askStatus).font(Brand.sans(Brand.TextSize.line)).foregroundStyle(Brand.flag)
            }
            LabeledValue(value: overview.agents.effective) { Text("Agents") }
            if let agentsStatus = overview.agents.status {
                Text(agentsStatus).font(Brand.sans(Brand.TextSize.line)).foregroundStyle(Brand.flag)
            }
            if let backup = overview.backup {
                LabeledValue(value: backup) { Text("Backup agent") }
            }
        }
    }

    @ViewBuilder private var accounts: some View {
        if let agents = setup.agentAccounts.accounts {
            VStack(spacing: Brand.Spacing.s) {
                ForEach(agents) { row($0) }
                backupTile(for: agents)
            }
        } else if setup.agentAccounts.why == nil {
            Sentence("Checking accounts…")
        }
    }

    private func row(_ a: AgentAccount) -> some View {
        Tile {
            LabeledValue(value: state(of: a)) {
                HStack(spacing: Brand.Spacing.s) {
                    if let pick = ProviderMark.from(instanceId: a.instanceId) {
                        ProviderMark(
                            provider: pick, isDeepSeek: a.instanceId == "deepseek", size: Brand.Size.statusSymbol)
                    }
                    Text(a.label)
                }
            }
            if let limitSummary = a.limitSummary() {
                Text(limitSummary)
                    .font(Brand.sans(Brand.TextSize.line))
                    .foregroundStyle(Brand.flag)
            }
            if let note = a.note, a.signedIn { Sentence(note) }
            rowBody(for: a)
        }
    }

    private func backupTile(for agents: [AgentAccount]) -> some View {
        let eligible = agents.filter { !($0.backupModels ?? []).isEmpty }
        let current = agents.first(where: { $0.backupModel != nil })
        return Tile {
            if let draft = backupDraft {
                backupDraftBody(draft, eligible: eligible)
            } else if let row = current, let modelId = row.backupModel {
                let modelName = row.backupModelLabel(for: modelId)
                let isAvailable =
                    row.enabled && row.signedIn && row.ready
                    && (row.backupModels?.contains(where: { $0.id == modelId }) == true)
                LabeledValue(value: "\(row.label) · \(modelName)") { Text("Backup account") }
                if isAvailable {
                    Sentence(
                        "Used only for new or continued default agent turns when your default account reaches a verified usage limit. Memory stays separate."
                    )
                } else {
                    Text("This backup is not ready right now, so Life will keep using your default account.")
                        .font(Brand.sans(Brand.TextSize.line))
                        .foregroundStyle(Brand.flag)
                }
                HStack(spacing: Brand.Spacing.s) {
                    if !eligible.isEmpty {
                        Chip(words: "Change backup", small: true) {
                            beginBackupSelection(current: current, eligible: eligible)
                        }
                    }
                    Chip(words: "Remove backup", small: true) {
                        act { _ = await setup.agentAccounts.clearBackup() }
                    }
                }
                .disabled(isRowActionBlocked)
            } else {
                LabeledValue(value: "None") { Text("Backup account") }
                Sentence(
                    "Optional. When your default account reaches a verified usage limit, Life can use a backup for default agent turns. Memory stays separate."
                )
                if !eligible.isEmpty {
                    Chip(words: "Choose backup", small: true) {
                        beginBackupSelection(current: nil, eligible: eligible)
                    }
                    .disabled(isRowActionBlocked)
                } else {
                    Sentence("Sign in to a ready agent account above to choose a backup.")
                }
            }
        }
    }

    @ViewBuilder
    private func backupDraftBody(_ draft: BackupDraft, eligible: [AgentAccount]) -> some View {
        let pickedAccount = eligible.first(where: { $0.instanceId == draft.instanceId })
        let pickedModel = pickedAccount?.backupModels?.first(where: { $0.id == draft.modelId })
        if draft.confirming, let account = pickedAccount, let model = pickedModel {
            LabeledValue(value: "\(account.label) · \(model.name)") { Text("Backup account") }
            Sentence("Use \(account.label) · \(model.name) as your backup agent account?")
            Sentence(
                "When your default account reaches a verified usage limit, Life may send conversation context to this account and use its plan allowance or paid usage for default agent turns. You can change or remove this backup at any time. Memory stays separate."
            )
            HStack(spacing: Brand.Spacing.s) {
                Chip(words: "Save backup", small: true) {
                    act {
                        if await setup.agentAccounts.setBackup(instanceId: account.instanceId, model: model.id) {
                            backupDraft = nil
                        }
                    }
                }
                QuietChip(words: "Back") { backupDraft?.confirming = false }
                QuietChip(words: "Cancel") { backupDraft = nil }
            }
            .disabled(isRowActionBlocked)
        } else {
            LabeledValue(value: "Choose") { Text("Backup account") }
            if eligible.isEmpty {
                Sentence("Sign in to a ready agent account above to choose a backup.")
            } else {
                GroupHeading(words: "Account")
                WrapLayout(spacing: Brand.Spacing.s) {
                    ForEach(eligible) { account in
                        LanguagePill(language: account.label, on: draft.instanceId == account.instanceId) {
                            backupDraft = BackupDraft(
                                instanceId: account.instanceId,
                                modelId: account.defaultBackupModel?.id ?? "",
                                confirming: false)
                        }
                    }
                }
                .disabled(isRowActionBlocked)
                if let models = pickedAccount?.backupModels, !models.isEmpty {
                    GroupHeading(words: "Model")
                    WrapLayout(spacing: Brand.Spacing.s) {
                        ForEach(models) { model in
                            LanguagePill(language: model.name, on: draft.modelId == model.id) {
                                backupDraft?.modelId = model.id
                            }
                        }
                    }
                    .disabled(isRowActionBlocked)
                }
            }
            HStack(spacing: Brand.Spacing.s) {
                if pickedAccount != nil, pickedModel != nil {
                    Chip(words: "Continue", small: true) { backupDraft?.confirming = true }
                }
                QuietChip(words: "Cancel") { backupDraft = nil }
            }
            .disabled(isRowActionBlocked)
        }
    }

    private func beginBackupSelection(current: AgentAccount?, eligible: [AgentAccount]) {
        guard let initial = eligible.first(where: { $0.instanceId == current?.instanceId }) ?? eligible.first else {
            return
        }
        let currentModel =
            current?.instanceId == initial.instanceId
            ? current?.backupModel.flatMap { id in initial.backupModels?.first(where: { $0.id == id })?.id }
            : nil
        backupDraft = BackupDraft(
            instanceId: initial.instanceId,
            modelId: currentModel ?? initial.defaultBackupModel?.id ?? "",
            confirming: false)
    }

    @ViewBuilder
    private func rowBody(for a: AgentAccount) -> some View {
        if let flow = setup.agentAccounts.signIn, flow.instanceId == a.instanceId {
            signIn(flow.step)
        } else if signingOut == a.id {
            Sentence(signOutMessage(for: a))
            HStack(spacing: Brand.Spacing.s) {
                Chip(words: "Sign out", small: true) {
                    signingOut = nil
                    act { await setup.agentAccounts.signOut(a.id) }
                }
                QuietChip(words: "Cancel") { signingOut = nil }
            }
            .disabled(isRowActionBlocked)
        } else if removing == a.id {
            Sentence("Remove \(a.label)? Agents set to use it will stop.")
            HStack(spacing: Brand.Spacing.s) {
                Chip(words: "Remove", small: true) {
                    removing = nil
                    act { await setup.agentAccounts.removeAccount(a.id) }
                }
                QuietChip(words: "Cancel") { removing = nil }
            }
            .disabled(isRowActionBlocked)
        } else {
            rowButtons(for: a)
        }
    }

    private func rowButtons(for a: AgentAccount) -> some View {
        HStack(spacing: Brand.Spacing.s) {
            if a.canInstall { Chip(words: "Install", small: true) { act { await setup.agentAccounts.install(a.id) } } }
            if a.canSignIn { Chip(words: "Sign in", small: true) { act { await setup.agentAccounts.signIn(a.id) } } }
            if a.canUpdate { Chip(words: "Update", small: true) { act { await setup.agentAccounts.update(a.id) } } }
            if a.canSignOut {
                Chip(words: "Sign out", small: true) {
                    removing = nil
                    signingOut = a.id
                }
            }
            if a.canAddAccount {
                Chip(words: "Add another account", small: true) {
                    act { await setup.agentAccounts.addAccount(from: a.id) }
                }
            }
            if a.canRemove {
                Chip(words: "Remove", small: true) {
                    signingOut = nil
                    removing = a.id
                }
            }
            Chip(words: a.enabled ? "Turn off" : "Turn on", small: true) {
                act { await setup.agentAccounts.turn(a.id, on: !a.enabled) }
            }
        }
        .disabled(isRowActionBlocked)
    }

    private func signOutMessage(for a: AgentAccount) -> String {
        if setup.agentAccounts.isPrimaryCodex(a) {
            return
                "Sign out of \(a.label)? It is Life’s ChatGPT login, so this also signs out Life’s memory and voice summaries and stops any running agents. Added accounts and your personal Codex CLI stay signed in."
        }
        return "Sign out of \(a.label)? This signs you out across this computer and stops any running agents."
    }

    /// A running sign-in: its page, the code to enter there, and what T3 asks back.
    @ViewBuilder private func signIn(_ step: AgentSignIn) -> some View {
        if step.terminal == true {
            Sentence("This account requires signing in from a terminal.")
        } else if step.url != nil {
            Sentence(
                step.pasteBack == "code"
                    ? "Finish in your browser, then paste the code here."
                    : "Finish signing in on the page in your browser.")
        } else if step.phase == "starting" {
            SignInPreparation().id(step.flowId)
        } else if step.phase == "verifying" {
            Sentence("Checking your sign-in…")
        }
        if let code = step.userCode {
            LabeledValue(value: code) { Text("Code") }
        }
        if let kind = step.pasteBack {
            Field(
                label: kind == "code" ? "Paste the code from the page" : "Paste the address the page ended on",
                text: $pasted, secure: true)
        }
        ForEach(step.fields ?? [], id: \.name) { f in
            Field(label: f.label, text: binding(f.name), secure: f.secret)
        }
        HStack(spacing: Brand.Spacing.s) {
            if step.pasteBack != nil || step.fields?.isEmpty == false {
                Chip(words: "Continue", small: true) {
                    act { await setup.agentAccounts.finishSignIn(pasted: pasted, values: values) }
                }
            }
            if step.url != nil { Chip(words: "Open again", small: true) { setup.agentAccounts.openSignInPage() } }
            QuietChip(words: "Cancel") { act { await setup.agentAccounts.cancelSignIn() } }
        }
        .disabled(setup.isAIBusy)
    }

    private func state(of a: AgentAccount) -> String {
        if !a.enabled { return "Off" }
        if setup.agentAccounts.signIn?.instanceId == a.instanceId { return "Signing in…" }
        if a.signedIn { return a.account.map { "Signed in as \($0)" } ?? "Signed in" }
        return a.note ?? (a.ready ? "Not signed in" : "Not ready")
    }

    private func binding(_ name: String) -> Binding<String> {
        Binding(get: { values[name] ?? "" }, set: { values[name] = $0 })
    }

    private func act(_ work: @escaping @MainActor () async -> Void) {
        Task {
            await work()
            pasted = ""
            values = [:]
        }
    }
}

/// Keep listening to T3 even when the browser takes longer than usual.
private struct SignInPreparation: View {
    @State private var delayed = false

    var body: some View {
        Sentence(
            delayed
                ? "Still waiting for the sign-in link. If no page opened, choose Cancel, then Sign in again."
                : "Preparing to sign in."
        )
        .task { await waitForSignInLink() }
    }

    private func waitForSignInLink() async {
        guard await Setup.wait(Setup.PollInterval.signInDelayedNotice) else { return }
        delayed = true
    }
}
