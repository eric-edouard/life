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
            act: {
                if setup.confirmingDeepSeek {
                    setup.confirmingDeepSeek = false
                    Task { await setup.pick(.openrouter) }
                } else {
                    setup.advance()
                }
            }
        ) {
            Part(at: 0) { Question("Which account do you want to use?") }
            Part(at: 1) {
                Lead(
                    "Your agents send work and context to the ChatGPT or Claude subscription you choose here unless you’ve already picked an agent account. DeepSeek alone is for memory only."
                )
            }
            Part(at: Self.controlsPartIndex) { AIMemoryControls(setup: setup, showsLinkControls: false) }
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
            if setup.showsCodexControls { await setup.readCodexScope() }
            if setup.supervisor.info?.started == true { await setup.readAgents() }
        }
    }
}
