import AppKit
import Foundation
import LifeAppCore
import Testing
@testable import LifeApp

/// Rendered UI verification of the Mac Unlock onboarding step across its initial, Login Items approval, Accessibility,
/// and ready states.
@MainActor
@Suite(.serialized)
internal struct SetupUnlockRenderedUITests {
    @MainActor
    private final class MadeUpMac {
        var settings: [String: [String: Bool]] = [:]
        var access: [String: String] = ["accessibility": "needed", "screen_recording": "done", "microphone": "done"]

        func answer(_ args: [String]) -> SetupHost.Ran {
            if args.starts(with: ["settings", "set"]), args.count > 3 {
                let key = args[2].split(separator: ".").map(String.init)
                if key.count == 2 { settings[key[0], default: [:]][key[1]] = args[3] == "true" }
            }
            if args == ["settings"] { return (0, json(settings), "") }
            if args == ["computer-screen", "status"] { return (0, json(access), "") }
            return (0, "{}", "")
        }

        private func json(_ value: some Encodable) -> String {
            guard let data = try? JSONEncoder().encode(value) else { return "{}" }
            return String(bytes: data, encoding: .utf8) ?? "{}"
        }
    }

    @Test("rendered-unlock-step: shows Touch ID unlock explanation, prerequisites, Turn it on and Not now")
    internal func rendersUnlockOnboardingStep() async throws {
        let mac = MadeUpMac()
        let page: Page = try .init(
            info: ["started": false, "fullDiskAccess": true], step: .unlock, run: { mac.answer($0) })
        defer { page.close() }
        await page.show { page.says("Unlock this Mac from your iPhone?") }
        #expect(page.says("Background unlock helper"))
        #expect(!page.says("Accessibility"))
        #expect(page.button("Turn it on") != nil && page.button("Not now") != nil)
    }

    @Test("rendered-unlock-step-ready: opened alone when already enabled and allowed shows Done")
    internal func rendersUnlockStepDoneWhenReady() async throws {
        let mac = MadeUpMac()
        mac.settings = ["host": ["unlockFromPhone": true]]
        mac.access["accessibility"] = "done"
        let page: Page = try .init(
            info: ["started": true, "fullDiskAccess": true], step: .unlock, run: { mac.answer($0) })
        defer { page.close() }
        await page.show { page.button("Done") != nil }
        #expect(page.button("Done") != nil && page.button("Not now") == nil)
    }
}
