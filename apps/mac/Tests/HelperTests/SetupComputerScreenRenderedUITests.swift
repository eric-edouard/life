import AppKit
import Foundation
import LifeAppCore
import Testing
@testable import LifeApp

/// Every state of "Let your computer reach you" on the real page, over a made-up helper: nothing asks macOS.
@MainActor
@Suite(.serialized)
internal struct SetupComputerScreenRenderedUITests {
    @MainActor
    private final class MadeUpMac {
        var settings: [String: [String: Bool]] = [:]
        var access: [String: String] = [
            "screen_recording": "needed", "accessibility": "needed",
        ]

        func answer(_ args: [String]) -> SetupHost.Ran {
            if args.starts(with: ["settings", "set"]), args.count > 3 {
                let key: [String] = args[2].split(separator: ".").map(String.init)
                if key.count == 2 { settings[key[0], default: [:]][key[1]] = args[3] == "true" }
            }
            if args == ["settings"] { return (0, json(settings), "") }
            if args == ["computer-screen", "status"] { return (0, json(access), "") }
            return (0, "{}", "")
        }

        private func json(_ value: some Encodable) -> String {
            guard let data: Data = try? JSONEncoder().encode(value) else { return "{}" }
            return String(bytes: data, encoding: .utf8) ?? "{}"
        }
    }

    @Test("rendered-computer-screen: one-press choices with no inline permission walls, and missing permission link")
    internal func everyState() async throws {
        let mac: MadeUpMac = .init()
        mac.access = ["screen_recording": "done", "accessibility": "done"]
        let page: Page = try .init(
            info: ["started": false, "fullDiskAccess": true], step: .computerScreen, run: { mac.answer($0) })
        defer { page.close() }
        await page.show { page.says("Find anything you saw") }
        #expect(page.says("Password managers are never read.") && !page.says("Use this computer from your phone"))
        #expect(page.button("Turn it on") != nil && page.button("Not now") != nil && page.button("Open again") == nil)

        await page.setup.answerScreen()
        await page.settle { page.says("Use this computer from your phone") }
        #expect(page.button("Turn it on") != nil && page.says("Only your phone can see your screen."))
    }

    @Test("rendered-computer-screen-denied: the chosen use stays visible with retry and skip")
    internal func denied() async throws {
        let mac: MadeUpMac = .init()
        let page: Page = try .init(
            info: ["started": false, "fullDiskAccess": true], step: .computerScreen, run: { mac.answer($0) })
        defer { page.close() }
        await page.show { page.button("Open Permissions") != nil }
        await page.setup.answerScreen()
        await page.settle { page.button("Try again") != nil }
        #expect(page.says("Find anything you saw") && page.button("Not now") != nil)
        #expect(page.button("Open Permissions") != nil && mac.settings.isEmpty)
    }

    @Test("rendered-computer-screen-alone: from his settings on a Mac already set up, it ends where it began")
    internal func openedAlone() async throws {
        let mac: MadeUpMac = .init()
        mac.settings = [
            "host": ["screenOnPhone": true], "screen": ["remembersWords": true],
        ]
        mac.access = ["screen_recording": "done", "accessibility": "done"]
        let page: Page = try .init(
            info: ["started": true, "fullDiskAccess": true], step: .computerScreen, run: { mac.answer($0) })
        defer { page.close() }
        await page.show { page.button("Done") != nil }
        #expect(page.button("Done") != nil && page.button("Continue") == nil)
        #expect(page.button("Not now") == nil && page.button("Back") == nil && !page.says("Step "))
        try await page.capture("mac-computer-screen-6-alone")
    }
}
