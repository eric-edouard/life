import AppKit
import LifeAppCore
import Testing
@testable import LifeApp

@MainActor
@Suite(.serialized)
internal struct SetupUnlockRenderedUITests {
    @Test("An unpaired Mac offers pairing without showing either permission")
    func rendersPairingFirst() async throws {
        let page = try Page(info: ["started": true, "phonePaired": false], step: .unlock)
        defer { page.close() }
        await page.show { page.button("Pair phone") != nil }
        #expect(page.says("Pair your phone first"))
        #expect(page.button("Pair phone") != nil && page.button("Not now") != nil)
        #expect(!page.says("Background unlock helper"))
    }

    @Test("Only the current Mac prerequisite is offered")
    func rendersUnlockOnboardingStep() async throws {
        let page = try Page(info: ["started": true, "phonePaired": true], step: .unlock, unlockDaemon: .notRegistered)
        defer { page.close() }
        await page.show { page.button("Set up unlock") != nil }
        #expect(page.says("Unlock this Mac from your phone?"))
        #expect(page.says("Background unlock helper"))
        #expect(!page.says("Accessibility"))
        #expect(page.button("Set up unlock") != nil && page.button("Not now") != nil)
    }

    @Test("A configured Mac hands off to the phone without claiming a password is saved")
    func rendersUnlockStepDoneWhenReady() async throws {
        let page = try Page(
            info: ["started": true, "phonePaired": true, "unlockFromPhone": true],
            step: .unlock, unlockDaemon: .enabled, unlockAccess: .on)
        defer { page.close() }
        await page.show { page.button("Done") != nil }
        #expect(page.says("Finish on your phone"))
        #expect(page.button("Done") != nil && page.button("Not now") == nil)
    }
}
