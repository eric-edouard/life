import AppKit
import LifeAppCore
import LifeAppWire
import SwiftUI

/// Step 1, this Mac: what it is, whether it can hear his voice itself, and the answer that starts Life.
struct ComputerStep: View {
    let setup: Setup

    var body: some View {
        SetupPage(setup: setup, answer: setup.computerAnswer, act: { setup.begin() }) {
            Part(at: 0) { Mark() }
            Part(at: 1) { Question("Welcome to Life") }
            Part(at: 2) {
                Lead("Life keeps your memory on this Mac. Nothing of yours goes anywhere you don’t choose.")
            }
            Part(at: 3) {
                Tile {
                    LabeledValue(value: setup.mac?.line ?? "Reading this Mac…") { Text("This Mac") }
                    if let mac = setup.mac {
                        Sentence(
                            mac.capable
                                ? "It can hear your voice itself."
                                : "Your voice will be heard by ElevenLabs: this Mac can’t do it itself yet.")
                    }
                }
            }
        }
    }
}
