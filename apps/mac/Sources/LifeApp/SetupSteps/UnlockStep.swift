import LifeAppCore
import SwiftUI

/// Unlock from iPhone: opened from his phone once he turns it on (or off); macOS asks for his password once, here.
struct UnlockStep: View {
    let setup: Setup

    private func submit() { Task { await setup.submitUnlock() } }

    var body: some View {
        SetupPage(
            setup: setup, answer: setup.unlockAnswer, isAnswerOn: !setup.changingUnlock,
            act: { submit() }
        ) {
            Part(at: 0) {
                Question(
                    setup.unlockWanted
                        ? "Let your iPhone unlock this computer?" : "Stop your iPhone unlocking this computer?")
            }
            Part(at: 1) {
                Lead(
                    setup.unlockWanted
                        ? "Face ID on your phone will open this computer's lock screen. macOS asks for your password and shows the same number as your phone."
                        : "Your phone's key and Life's lock-screen part come off this Mac.")
            }
            Part(at: 2) {
                PrivacyLine(
                    "Life never sees your Mac password. Your phone's key never leaves it, and only Face ID can use it. Your password still unlocks the Mac as always."
                )
            }
            if let why = setup.saveWhy {
                Part(at: 3) { Text(why).font(Brand.sans(Brand.TextSize.line)).foregroundStyle(Brand.flag) }
            }
        }
    }
}
