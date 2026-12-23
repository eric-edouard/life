import LifeAppCore
import SwiftUI

/// Never sleep: Life works as an always-on host, so his Mac stays awake with its lid closed; picked on, his to turn off.
struct PowerStep: View {
    let setup: Setup

    private func submit() { Task { await setup.submitPower() } }

    var body: some View {
        SetupPage(
            setup: setup, answer: setup.powerAnswer, isAnswerOn: !setup.grantingNeverSleep,
            act: { submit() }
        ) {
            Part(at: 0) { Question("Keep your computer always on?") }
            Part(at: 1) {
                Lead(
                    "Your phone and your agents reach Life only while your Mac is awake, so Life works best as a small server."
                )
            }
            Part(at: 2) {
                VStack(spacing: Brand.Spacing.s) {
                    OptionCard(
                        title: "Always on", small: "even with the lid closed", fig: "", pick: true,
                        chosen: setup.keepsAwake
                    ) { setup.keepsAwake = true }
                    OptionCard(
                        title: "Sleep as usual", small: "Life pauses while it sleeps", fig: "", pick: false,
                        chosen: !setup.keepsAwake
                    ) { setup.keepsAwake = false }
                }
            }
            Part(at: 3) {
                PrivacyLine(
                    "The screen still turns off. Your Mac sleeps on its own at 10% battery or when it gets too hot. macOS asks for your password once. Change it any time in Settings, from your phone too."
                )
            }
            if let why = setup.saveWhy {
                Part(at: 4) { Text(why).font(Brand.sans(Brand.TextSize.line)).foregroundStyle(Brand.flag) }
            }
        }
    }
}
