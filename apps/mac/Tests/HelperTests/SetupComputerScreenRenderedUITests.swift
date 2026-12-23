import AppKit
import LifeAppCore
import Testing
@testable import LifeApp

/// Every state of "Let your computer reach you" on the real page, over a made-up helper: nothing asks macOS.
@MainActor
@Suite(.serialized)
internal struct SetupComputerScreenRenderedUITests {
    @MainActor
    private final class MadeUpMac {
        var isChosen: Bool?
        var access: [String: String] = [
            "screen_recording": "needed", "microphone": "needed", "accessibility": "needed",
        ]

        func answer(_ args: [String]) -> SetupHost.Ran {
            if args.starts(with: ["settings", "set", "host.screenOnPhone"]) { isChosen = args[3] == "true" }
            if args == ["settings"] {
                let host: String = isChosen.map { "\"screenOnPhone\":\($0)" } ?? ""
                return (0, "{\"sources\":[],\"host\":{\(host)}}", "")
            }
            if args == ["computer-screen", "status"] {
                let read: String = access.map { "\"\($0.key)\":\"\($0.value)\"" }.joined(separator: ",")
                return (0, "{\(read)}", "")
            }
            return (0, "{}", "")
        }
    }

    @Test("rendered-computer-screen: first look, waiting, one refused, everything on")
    internal func everyState() async throws {
        let mac: MadeUpMac = .init()
        let page: Page = try .init(
            info: ["started": false, "fullDiskAccess": true], step: .computerScreen, run: { mac.answer($0) })
        defer { page.close() }
        await page.show { page.says("Let your computer reach you") }
        for line in [
            "Let your computer reach you", "Screen and computer sound", "Microphone", "Control",
            "Only your phone can see your screen.",
        ] {
            #expect(page.says(line), "\(line)")
        }
        #expect(page.button("Turn it on") != nil && page.button("Not now") != nil && page.button("Open again") == nil)
        try await page.capture("mac-computer-screen-1-first")

        await page.setup.answerScreen()
        await page.settle { page.says("Waiting for you to allow Life…") }
        #expect(page.button("Open again") != nil && page.button("Next: Microphone") != nil)
        try await page.capture("mac-computer-screen-2-waiting")

        mac.access["screen_recording"] = "done"
        await page.setup.refresh()
        await page.setup.answerScreen()
        await page.setup.answerScreen()
        mac.access["accessibility"] = "done"
        await page.setup.refresh()
        await page.settle { page.button("Continue") != nil }
        #expect(page.says("Off: only the other side of a call is remembered") && page.button("Not now") == nil)
        try await page.capture("mac-computer-screen-3-microphone-refused")

        mac.access["microphone"] = "done"
        await page.setup.refresh()
        await page.settle { !page.says("Off: ") }
        #expect(!page.says("Off: ") && page.button("Open again") == nil)
        try await page.capture("mac-computer-screen-4-on")
    }

    @Test("rendered-computer-screen-alone: from his settings on a Mac already set up, it ends where it began")
    internal func openedAlone() async throws {
        let mac: MadeUpMac = .init()
        mac.isChosen = true
        mac.access = ["screen_recording": "done", "microphone": "done", "accessibility": "done"]
        let page: Page = try .init(
            info: ["started": true, "fullDiskAccess": true], step: .computerScreen, run: { mac.answer($0) })
        defer { page.close() }
        await page.show { page.button("Done") != nil }
        #expect(page.button("Done") != nil && page.button("Continue") == nil)
        #expect(page.button("Not now") == nil && page.button("Back") == nil && !page.says("Step "))
        try await page.capture("mac-computer-screen-5-alone")
    }
}
