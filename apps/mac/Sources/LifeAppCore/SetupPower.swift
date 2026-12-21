import Foundation
import LifeAppWire

/// `life settings never-sleep grant`'s answer.
struct Granted: Decodable { let granted: Bool }

extension Setup {
    // MARK: - Never sleep

    /// The answer's words: what his pick does.
    public var powerAnswer: String {
        if grantingNeverSleep { return "Waiting for your password…" }
        return keepsAwake ? "Keep it always on" : "Let it sleep as usual"
    }

    /// His pick saved: always on asks for his password once (the helper's `never-sleep grant`, macOS' own prompt), then the
    /// setting; a refused prompt keeps the step with its words. Sleep as usual saves the setting off.
    public func submitPower() async {
        let next = SetupStep.moved(from: step, by: 1, live: live)
        if keepsAwake {
            grantingNeverSleep = true
            let ran = await host.run(["settings", "never-sleep", "grant"])
            grantingNeverSleep = false
            guard case .success(let answer) = HelperRead.parse(Granted.self, code: ran.code, out: ran.out), answer.granted
            else {
                saveWhy = "Life needs your password once to keep this Mac awake. Try again, or let it sleep as usual."
                return
            }
        }
        guard await writeSetting("host.neverSleep", keepsAwake) else { return }
        if let next { explicit = nil; keep(next) }
    }
}
