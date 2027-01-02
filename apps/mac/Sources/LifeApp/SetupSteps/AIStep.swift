import LifeAppCore
import LifeAppWire
import SwiftUI

/// Step 3, how Life thinks: cards that each say where his words go, then the lines that make the choice real.
struct AIStep: View {
    private static let controlsPartIndex: Int = 2

    let setup: Setup

    var body: some View {
        SetupPage(
            setup: setup,
            answer: setup.needsIdentityConfirmation
                ? "That’s me" : (setup.checkingForMove || setup.moveOffer != nil ? nil : setup.aiAnswer),
            isAnswerOn: setup.needsIdentityConfirmation
                ? setup.canConfirmYou
                : (setup.isChoosingFreshAI ? setup.canCommitFreshAI : true),
            act: act
        ) {
            if setup.needsIdentityConfirmation {
                IdentityFields(setup: setup)
            } else if setup.deferringAI {
                HStack {
                    Spinner(); Sentence("Setting up Life…")
                }
            } else if setup.checkingForMove {
                HStack {
                    Spinner(); Sentence("Looking for a Life backup…")
                }
            } else if let existing = setup.moveOffer {
                Part(at: 0) { Question("How do you want to start?") }
                Part(at: 1) { MoveChoices(setup: setup, existing: existing) }
            } else {
                if setup.supervisor.info?.started == false && !setup.isAIRunning {
                    QuietChip(words: "Edit details") { setup.editIdentity() }
                }
                Part(at: 0) { Question("Which AI should Life use?") }
                Part(at: 1) {
                    Lead("It runs your memory, voice, Ask Life and agents.")
                    if setup.supervisor.info?.started == false {
                        VStack(alignment: .leading, spacing: Brand.Spacing.s) {
                            GroupHeading(words: "What can agents do without asking?")
                            OptionCard(
                                title: "Full Access",
                                small: "Agents run commands, change files and use your apps without asking.",
                                chosen: setup.agentAccess == .full
                            ) {
                                setup.agentAccess = .full
                            }
                            OptionCard(
                                title: "Ask me first",
                                small: "Agents ask before each command, file change or app action.",
                                chosen: setup.agentAccess == .ask
                            ) {
                                setup.agentAccess = .ask
                            }
                        }
                        .disabled(setup.isAIBusy || setup.flows["ai"] != nil)
                        VStack(alignment: .leading, spacing: Brand.Spacing.compact) {
                            Toggle(
                                "Draft my replies",
                                isOn: Binding(get: { setup.draftReplies }, set: { setup.draftReplies = $0 })
                            )
                            .toggleStyle(LifeSwitchStyle())
                            .font(Brand.sans(Brand.TextSize.body, 600))
                            .disabled(setup.isAIBusy)
                            Text(
                                "When you owe someone a reply, Life prepares a draft for you to review. Your AI provider reads the chat and related details to write it. Life sends it only after you approve. You can change this later in Settings."
                            )
                            .font(Brand.sans(Brand.TextSize.line))
                            .foregroundStyle(Brand.muted)
                            .fixedSize(horizontal: false, vertical: true)
                        }
                    }
                }
                Part(at: Self.controlsPartIndex) { AIMemoryControls(setup: setup, isAccountsPage: false) }
                if let why = setup.deferAIWhy { Sentence(why) }
                if setup.canStartWithoutAI {
                    Sentence("Set up later skips agents and drafts. Memory and Ask Life wait until you connect AI.")
                    QuietChip(words: "Set up later") { startWithoutAI() }
                } else if setup.supervisor.info?.started == true && setup.flows["ai"] == nil && setup.canDeferAISetup {
                    Sentence("You can continue setup now. Memory and Ask Life wait until you connect AI.")
                    QuietChip(words: "Set up later") { setup.deferAISetup() }
                }
            }
        }
        .task {
            if setup.supervisor.info?.started == true { await setup.readAgents() }
        }
    }

    private func startWithoutAI() {
        Task { await setup.startWithoutAI() }
    }

    private func act() {
        if setup.needsIdentityConfirmation {
            setup.confirmYou()
        } else if setup.confirmingDeepSeek {
            setup.confirmingDeepSeek = false
            if setup.supervisor.info?.started == false {
                setup.pendingAI = .openrouter
                if setup.agentAccess != nil {
                    Task { await setup.pick(.openrouter) }
                }
            } else {
                Task { await setup.pick(.openrouter) }
            }
        } else if setup.isChoosingFreshAI {
            if let choice = setup.pendingAI, setup.agentAccess != nil {
                Task { await setup.pick(choice) }
            }
        } else {
            setup.advance()
        }
    }
}
