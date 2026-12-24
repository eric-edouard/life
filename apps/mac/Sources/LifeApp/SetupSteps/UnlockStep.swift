import LifeAppCore
import SwiftUI

/// The old Unlock from iPhone, still on this Mac: opened from Computer setup; macOS asks for his password once, here.
struct UnlockStep: View {
    let setup: Setup

    private func submit() { Task { await setup.submitUnlock() } }

    var body: some View {
        SetupPage(
            setup: setup, answer: setup.unlockAnswer, isAnswerOn: !setup.changingUnlock,
            act: { submit() }
        ) {
            Part(at: 0) { Question("Stop your iPhone unlocking this Mac?") }
            Part(at: 1) {
                Lead(
                    setup.keptOtherRules
                        ? "Another app’s or your organization’s lock screen rules were left as they were."
                        : "Your phone's key and Life's lock-screen part come off this Mac.")
            }
            if let why = setup.saveWhy {
                Part(at: 2) { Text(why).font(Brand.sans(Brand.TextSize.line)).foregroundStyle(Brand.flag) }
            }
        }
    }
}
