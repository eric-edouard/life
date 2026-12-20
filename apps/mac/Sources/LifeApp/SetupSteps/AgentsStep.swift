import LifeAppCore
import LifeAppWire
import SwiftUI

/// Unified AI accounts, opened from the menu or a Mac step: the agent accounts T3 lists alongside the memory provider
/// choices, explicit ChatGPT linking, and Codex advanced controls. Each agent row shows T3's words and only the controls
/// T3 says apply now; a sign-in opens its page in his browser and asks here only for what T3 asks back.
struct AgentsStep: View {
    let setup: Setup
    @State private var pasted = ""
    @State private var values: [String: String] = [:]
    /// The account whose Sign out he tapped: asks once before signing out.
    @State private var signingOut: String?
    /// The added account whose Remove he tapped: asks once.
    @State private var removing: String?

    private var isRowActionBlocked: Bool { setup.isAIBusy || setup.agentSignIn != nil }

    var body: some View {
        SetupPage(setup: setup, answer: "Done", act: { setup.closeAgents() }) {
            Part(at: 0) { Question("AI accounts") }
            Part(at: 1) {
                Lead("Manage the accounts your agents run on and the account Life uses for memory.")
            }
            Part(at: 2) {
                VStack(alignment: .leading, spacing: Brand.Spacing.s) {
                    GroupHeading(
                        words: "Agent accounts",
                        note: "If you have several, pick one in Settings › Agents › Agents run on.")
                    accounts
                    if let why = setup.agentsWhy {
                        Text(why).font(Brand.sans(Brand.TextSize.line)).foregroundStyle(Brand.flag)
                    }
                }
            }
            Part(at: 3) {
                VStack(alignment: .leading, spacing: Brand.Spacing.s) {
                    GroupHeading(words: "Memory and summaries")
                    AIMemoryControls(setup: setup, showsLinkControls: true)
                }
            }
            Part(at: 4) { PrivacyLine("Each account signs in on its own site. Life never stores passwords.") }
        }
        .onChange(of: isRowActionBlocked) { _, blocked in
            if blocked {
                signingOut = nil
                removing = nil
            }
        }
        .task {
            await setup.readCodexScope()
            await setup.followAgents()
        }
    }

    @ViewBuilder private var accounts: some View {
        if let agents = setup.agents {
            VStack(spacing: Brand.Spacing.s) {
                ForEach(agents) { row($0) }
            }
        } else if setup.agentsWhy == nil {
            Sentence("Checking accounts…")
        }
    }

    private func row(_ a: AgentAccount) -> some View {
        Tile {
            LabeledValue(value: state(of: a)) { Text(a.label) }
            if let note = a.note, a.signedIn { Sentence(note) }
            rowBody(for: a)
        }
    }

    @ViewBuilder
    private func rowBody(for a: AgentAccount) -> some View {
        if let flow = setup.agentSignIn, flow.instanceId == a.instanceId {
            signIn(flow.step)
        } else if signingOut == a.id {
            Sentence(signOutMessage(for: a))
            HStack(spacing: Brand.Spacing.s) {
                Chip(words: "Sign out", small: true) {
                    signingOut = nil
                    act { await setup.signOutAgent(a.id) }
                }
                QuietChip(words: "Cancel") { signingOut = nil }
            }
            .disabled(isRowActionBlocked)
        } else if removing == a.id {
            Sentence("Remove \(a.label)? Agents set to use it will stop.")
            HStack(spacing: Brand.Spacing.s) {
                Chip(words: "Remove", small: true) {
                    removing = nil
                    act { await setup.removeAgentAccount(a.id) }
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
            if a.canInstall { Chip(words: "Install", small: true) { act { await setup.installAgent(a.id) } } }
            if a.canSignIn { Chip(words: "Sign in", small: true) { act { await setup.signInAgent(a.id) } } }
            if a.canUpdate { Chip(words: "Update", small: true) { act { await setup.updateAgent(a.id) } } }
            if a.canSignOut {
                Chip(words: "Sign out", small: true) {
                    removing = nil
                    signingOut = a.id
                }
            }
            if a.canAddAccount {
                Chip(words: "Add another account", small: true) {
                    act { await setup.addAgentAccount(from: a.id) }
                }
            }
            if a.canRemove {
                Chip(words: "Remove", small: true) {
                    signingOut = nil
                    removing = a.id
                }
            }
            Chip(words: a.enabled ? "Turn off" : "Turn on", small: true) {
                act { await setup.turnAgent(a.id, on: !a.enabled) }
            }
        }
        .disabled(isRowActionBlocked)
    }

    private func signOutMessage(for a: AgentAccount) -> String {
        if setup.isLinkedPrimaryCodex(a) {
            return
                "Sign out of \(a.label)? Because it is linked to Life’s ChatGPT login, this also signs out Life’s memory and voice summaries and stops any running agents. Added accounts and your personal Codex CLI stay signed in."
        }
        return "Sign out of \(a.label)? This signs you out across this computer and stops any running agents."
    }

    /// A running sign-in: its page, the code to enter there, and what T3 asks back.
    @ViewBuilder private func signIn(_ step: AgentSignIn) -> some View {
        if step.terminal == true {
            Sentence("This account requires signing in from a terminal.")
        } else if step.url != nil {
            Sentence("Finish signing in on the page in your browser.")
        } else if step.phase == "starting" {
            Sentence("Preparing to sign in.")
        }
        if let code = step.userCode {
            LabeledValue(value: code) { Text("Code") }
        }
        if let kind = step.pasteBack {
            Field(
                label: kind == "code" ? "Paste the code from the page" : "Paste the address the page ended on",
                text: $pasted)
        }
        ForEach(step.fields ?? [], id: \.name) { f in
            Field(label: f.label, text: binding(f.name), secure: f.secret)
        }
        HStack(spacing: Brand.Spacing.s) {
            if step.pasteBack != nil || step.fields?.isEmpty == false {
                Chip(words: "Continue", small: true) {
                    act { await setup.finishAgentSignIn(pasted: pasted, values: values) }
                }
            }
            if step.url != nil { Chip(words: "Open again", small: true) { setup.openAgentSignInPage() } }
            QuietChip(words: "Cancel") { act { await setup.cancelAgentSignIn() } }
        }
        .disabled(setup.isAIBusy)
    }

    private func state(of a: AgentAccount) -> String {
        if !a.enabled { return "Off" }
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
