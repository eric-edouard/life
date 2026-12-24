import Foundation
import LifeAppWire

extension Setup {
    // MARK: - The old Unlock from iPhone

    /// The answer's words: what his tap does.
    public var unlockAnswer: String {
        if keptOtherRules { return "Continue" }
        return changingUnlock ? "Waiting for your password…" : "Stop my iPhone unlocking this Mac"
    }

    /// His tap: macOS' own admin prompt takes the old Unlock off (`settings unlock remove`); a declined prompt or a
    /// refused change keeps the step with words saying which.
    public func submitUnlock() async {
        if keptOtherRules {
            keptOtherRules = false
            advance()
            return
        }
        changingUnlock = true
        let ran = await host.run(["settings", "unlock", "remove"])
        changingUnlock = false
        switch HelperRead.parse(UnlockAnswer.self, code: ran.code, out: ran.out) {
        case .success(let answer) where answer.removed:
            saveWhy = nil
            keptOtherRules = answer.otherRulesLeft
            if !keptOtherRules { advance() }
        case .success(let answer) where answer.declined:
            saveWhy = "macOS needs your password to change this. Try again when you’re at your Mac."
        case .success(let answer) where answer.notPutBack:
            saveWhy = "Your computer could open without a password"
        case .success, .failure:
            saveWhy = "Life couldn’t take itself off this Mac’s lock screen."
        }
    }
}
