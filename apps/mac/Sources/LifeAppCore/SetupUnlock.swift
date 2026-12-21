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
        let answer = try? HelperRead.parse(UnlockAnswer.self, code: ran.code, out: ran.out).get()
        guard (answer?.installed ?? answer?.removed) == true else {
            saveWhy =
                answer?.declined == true
                ? "macOS needs your password to change this. Try again when you’re at your Mac."
                : unlockWanted
                    ? "Life couldn’t add itself to this Mac’s lock screen, so unlock from iPhone stays off."
                    : "Life couldn’t take itself off this Mac’s lock screen, so unlock from iPhone stays on."
            return
        }
        saveWhy = nil
        if let next = SetupStep.moved(from: step, by: 1, live: live) { explicit = nil; keep(next) }
    }
}
