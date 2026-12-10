import AppKit
import LifeAppCore
import LifeAppWire
import SwiftUI

/// Step 3, how Life thinks: three cards that each say where his words go, then the lines that make the choice real.
struct AIStep: View {
    let setup: Setup

    private func runFlow() { Task { await setup.runFlow("ai") } }

    var body: some View {
        SetupPage(setup: setup, answer: setup.aiAnswer, act: { setup.advance() }) {
            Part(at: 0) { Question("Which AI should Life think with?") }
            Part(at: 1) {
                Lead(
                    "Life sends it your words to understand them, on your own account. You can switch later by asking Life."
                )
            }
            Part(at: 2) { cards }
            if let flow = setup.flows["ai"] {
                Part(at: 3) {
                    Tile { FlowLinesView(flow: flow) { runFlow() } }
                }
            }
            if let ai = setup.ai, ai != .claude {
                Part(at: 4) {
                    PrivacyLine(
                        "OpenRouter keeps no copy, and Life only uses providers that promise to keep nothing (zero data retention). Life caps your key at $20; change it on OpenRouter any time."
                    )
                }
            }
        }
    }

    /// The three answers, dimmed and taking no tap while the flow starts the one already picked.
    private var cards: some View {
        let running = setup.isAIRunning
        return VStack(spacing: Brand.Spacing.s) {
            ForEach(setup.catalog?.aiPicks ?? [], id: \.id) { card in
                OptionCard(
                    title: card.name, small: card.line, fig: card.fig.isEmpty ? nil : card.fig,
                    figSmall: card.figSmall, chosen: setup.ai?.rawValue == card.id
                ) {
                    guard let pick = AIPick(rawValue: card.id) else { return }
                    Task { await setup.pick(pick) }
                }
            }
        }
        .disabled(running)
        .opacity(running ? Brand.Opacity.running : Brand.Opacity.opaque)
    }
}
