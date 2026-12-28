import LifeAppCore
import SwiftUI

struct PowerStep: View {
    let setup: Setup

    private var note: String? {
        if setup.hasLidHold && setup.powerMode != .closedLid {
            return "Sleep is still disabled. After saving, check Computer sleep before closing the lid."
        }
        switch setup.powerMode {
        case .closedLid:
            let warning = "This also uses battery power. Your Mac can sleep at 10% battery or if it gets too hot."
            return setup.needsPowerApproval ? warning + " macOS will ask for administrator approval." : warning
        case .pluggedIn:
            return setup.canChooseClosedLid ? "Closing the lid or unplugging lets your Mac sleep as usual." : nil
        case .off, nil: return nil
        }
    }

    private func answer() {
        Task { await setup.submitPower() }
    }

    var body: some View {
        SetupPage(
            setup: setup, answer: setup.isSavingPower ? "Saving…" : "Save",
            isAnswerOn: setup.powerMode != nil && !setup.isSavingPower, footerNote: note,
            act: answer
        ) {
            Part(at: 0) { Question("When should your computer stay awake?") }
            Part(at: 1) { Lead("Life can work while the screen is off. It pauses when your Mac sleeps.") }
            Part(at: 2) {
                VStack(spacing: Brand.Spacing.s) {
                    OptionCard(title: "Awake while plugged in", pick: true, chosen: setup.powerMode == .pluggedIn) {
                        setup.choosePower(.pluggedIn)
                    }
                    if setup.canChooseClosedLid {
                        OptionCard(title: "Awake with the lid closed too", chosen: setup.powerMode == .closedLid) {
                            setup.choosePower(.closedLid)
                        }
                    }
                    OptionCard(title: "Sleep as usual", chosen: setup.powerMode == .off) {
                        setup.choosePower(.off)
                    }
                }
                .disabled(setup.isSavingPower)
            }
            if let why = setup.saveWhy {
                Part(at: 3) { Text(why).font(Brand.sans(Brand.TextSize.line)).foregroundStyle(Brand.flag) }
            }
        }
    }
}
