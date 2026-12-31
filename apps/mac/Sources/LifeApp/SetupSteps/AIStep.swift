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
            isAnswerOn: !setup.needsIdentityConfirmation || setup.canConfirmYou,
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
                    Lead(
                        "It runs your memory, voice, Ask Life and agents. OpenRouter models keep nothing you send, unless marked."
                    )
                    if setup.supervisor.info?.started == false {
                        Sentence(
                            "Choosing AI gives agents Full Access to your computer and turns on Draft my replies. Your AI provider can read the chat and related details to draft a reply before you approve sending it. Change either in Settings."
                        )
                    }
                }
                Part(at: Self.controlsPartIndex) { AIMemoryControls(setup: setup, isAccountsPage: false) }
                if let why = setup.deferAIWhy { Sentence(why) }
                if setup.canStartWithoutAI {
                    Sentence("You can continue setup now. Memory and Ask Life wait until you connect AI.")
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
            Task { await setup.pick(.openrouter) }
        } else {
            setup.advance()
        }
    }
}
