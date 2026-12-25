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
            "screen_recording": "needed", "microphone": "needed", "accessibility": "needed",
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

    @Test("rendered-computer-screen: each use, macOS asked, the microphone refused, everything on")
    internal func everyState() async throws {
        let mac: MadeUpMac = .init()
        let page: Page = try .init(
            info: ["started": false, "fullDiskAccess": true], step: .computerScreen, run: { mac.answer($0) })
        defer { page.close() }
        await page.show { page.says("Find anything you saw") }
        #expect(page.says("Password managers are never read.") && !page.says("Remember your calls"))
        #expect(page.button("Turn it on") != nil && page.button("Not now") != nil && page.button("Open again") == nil)
        try await page.capture("mac-computer-screen-1-find")

        await page.setup.answerScreen()
        await page.settle { page.says("Turn on Life in the list") }
        #expect(page.button("Open again") != nil && page.button("Not now") != nil && page.button("Turn it on") == nil)
        try await page.capture("mac-computer-screen-2-macos-asks")

        mac.access["screen_recording"] = "done"
        await page.setup.refresh()
        await page.setup.answerScreen()
        await page.settle { page.says("Remember your calls") }
        #expect(page.button("Allow microphone") != nil && page.says("Telling them is up to you."))
        try await page.capture("mac-computer-screen-3-calls")

        await page.setup.answerScreen()
        await page.settle { page.says("The microphone is off for Life") }
        #expect(page.button("Open again") != nil && page.button("Continue") != nil && page.button("Not now") == nil)
        try await page.capture("mac-computer-screen-4-microphone-refused")

        await page.setup.answerScreen()
        await page.settle { page.says("Use this computer from your phone") }
        #expect(page.button("Allow control") != nil && page.says("Only your phone can see your screen."))
        try await page.capture("mac-computer-screen-5-phone")
    }

    @Test("rendered-computer-screen-alone: from his settings on a Mac already set up, it ends where it began")
    internal func openedAlone() async throws {
        let mac: MadeUpMac = .init()
        mac.settings = [
            "host": ["screenOnPhone": true], "screen": ["remembersWords": true], "voice": ["listensToCalls": true],
        ]
        mac.access = ["screen_recording": "done", "microphone": "done", "accessibility": "done"]
        let page: Page = try .init(
            info: ["started": true, "fullDiskAccess": true], step: .computerScreen, run: { mac.answer($0) })
        defer { page.close() }
        await page.show { page.button("Done") != nil }
        #expect(page.button("Done") != nil && page.button("Continue") == nil)
        #expect(page.button("Not now") == nil && page.button("Back") == nil && !page.says("Step "))
        try await page.capture("mac-computer-screen-6-alone")
    }
}
