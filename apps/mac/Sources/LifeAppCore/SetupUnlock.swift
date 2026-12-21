import Foundation
import LifeAppWire

extension Setup {
    // MARK: - Unlock from iPhone

    /// The answer's words: what his tap does, as his phone's switch says.
    public var unlockAnswer: String {
        if changingUnlock { return "Waiting for your password…" }
        return unlockWanted ? "Let my iPhone unlock this Mac" : "Stop my iPhone unlocking this Mac"
    }

    /// His tap: macOS' own admin prompt installs (or removes) the plug-in, its helper and his phone's key
    /// (`settings unlock install|remove`); a declined prompt or a refused change keeps the step with words saying which.
    public func submitUnlock() async {
        changingUnlock = true
        let ran = await host.run(["settings", "unlock", unlockWanted ? "install" : "remove"])
        changingUnlock = false
        switch HelperRead.parse(UnlockAnswer.self, code: ran.code, out: ran.out) {
        case .success(let answer) where (answer.installed ?? answer.removed) == true:
            saveWhy = nil
            if let next = SetupStep.moved(from: step, by: 1, live: live) { explicit = nil; keep(next) }
        case .success(let answer) where answer.declined == true:
            saveWhy = "macOS needs your password to change this. Try again when you’re at your Mac."
        case .success, .failure:
            saveWhy =
                unlockWanted
                ? "Life couldn’t add itself to this Mac’s lock screen."
                : "Life couldn’t take itself off this Mac’s lock screen."
        }
    }
}
