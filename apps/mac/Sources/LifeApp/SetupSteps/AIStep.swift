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
            answer: setup.aiAnswer,
            act: act
        ) {
            Part(at: 0) { Question("Which AI should Life use?") }
            Part(at: 1) {
                Lead(
                    "It runs your memory, voice, Ask Life and agents. OpenRouter uses zero data retention providers only, so nothing goes to Anthropic or OpenAI."
                )
            }
            Part(at: Self.controlsPartIndex) { AIMemoryControls(setup: setup, isAccountsPage: false) }
            if let note = setup.neverSleepNote {
                Part(at: Self.controlsPartIndex + 1) {
                    Text(note)
                        .font(Brand.sans(Brand.FontSize.small))
                        .foregroundStyle(Brand.muted)
                        .fixedSize(horizontal: false, vertical: true)
                }
            }
        }
        .task {
            if setup.supervisor.info?.started == true { await setup.readAgents() }
        }
    }

    private func act() {
        if setup.confirmingDeepSeek {
            setup.confirmingDeepSeek = false
            Task { await setup.pick(.openrouter) }
        } else {
            setup.advance()
        }
    }
}
