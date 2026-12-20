import LifeAppCore
import LifeAppWire
import SwiftUI

/// Agent accounts, opened from the menu or a Mac step: the AI accounts his agents run on, as T3 lists them. Each row shows
/// T3's words and only the controls T3 says apply now (turn on or off, sign in, sign out, update, add another account of
/// its provider, remove one added); a sign-in opens its page in his browser and asks here only for what T3 asks back (a code to paste, a key
/// to type).
struct AgentsStep: View {
    let setup: Setup
    @State private var pasted = ""
    @State private var values: [String: String] = [:]
    /// The account whose Sign out he tapped: it signs out across this Mac, so it asks once.
    @State private var signingOut: String?
    /// The added account whose Remove he tapped: it asks once.
    @State private var removing: String?

    var body: some View {
        SetupPage(setup: setup, answer: "Done", act: { setup.closeAgents() }) {
            Part(at: 0) { Question("Agent accounts") }
            Part(at: 1) {
                Lead(
                    "Sign in to the subscription you chose in setup. If you have several accounts, pick one in Settings › Agents › Agents run on."
                )
            }
            Part(at: 2) { accounts }
            if let why = setup.agentsWhy {
                Part(at: 3) { Text(why).font(Brand.sans(Brand.TextSize.line)).foregroundStyle(Brand.flag) }
            }
            Part(at: 4) { PrivacyLine("Each account signs in on its own site. Life never stores passwords.") }
        }
        .task { await setup.followAgents() }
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
            if let flow = setup.agentSignIn, flow.instanceId == a.instanceId {
                signIn(flow.step)
            } else if signingOut == a.id {
                Sentence(
                    "Sign out of \(a.label)? This signs you out across this computer and stops any running agents.")
                HStack(spacing: Brand.Spacing.s) {
                    Chip(words: "Sign out", small: true) {
                        signingOut = nil
                        act { await setup.signOutAgent(a.id) }
                    }
                    QuietChip(words: "Cancel") { signingOut = nil }
                }
                .disabled(setup.isAskingAgents)
            } else if removing == a.id {
                Sentence("Remove \(a.label)? Agents set to use it will stop.")
                HStack(spacing: Brand.Spacing.s) {
                    Chip(words: "Remove", small: true) {
                        removing = nil
                        act { await setup.removeAgentAccount(a.id) }
                    }
                    QuietChip(words: "Cancel") { removing = nil }
                }
                .disabled(setup.isAskingAgents)
            } else {
                HStack(spacing: Brand.Spacing.s) {
                    if a.canInstall { Chip(words: "Install", small: true) { act { await setup.installAgent(a.id) } } }
                    if a.canSignIn { Chip(words: "Sign in", small: true) { act { await setup.signInAgent(a.id) } } }
                    if a.canUpdate { Chip(words: "Update", small: true) { act { await setup.updateAgent(a.id) } } }
                    if a.canSignOut { Chip(words: "Sign out", small: true) { signingOut = a.id } }
                    if a.canAddAccount {
                        Chip(words: "Add another account", small: true) {
                            act { await setup.addAgentAccount(from: a.id) }
                        }
                    }
                    if a.canRemove { Chip(words: "Remove", small: true) { removing = a.id } }
                    Chip(words: a.enabled ? "Turn off" : "Turn on", small: true) {
                        act { await setup.turnAgent(a.id, on: !a.enabled) }
                    }
                }
                .disabled(setup.isAskingAgents)
            }
        }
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
        .disabled(setup.isAskingAgents)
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
