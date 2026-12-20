import XCTest

@MainActor final class OmiSetupTests: FlowTest {
    func testReadLightGuideBeforePairing() {
        // A fresh onboarding record after the notifications step, scoped to this launch.
        let setup = """
            {"isBegun":true,"hasCompletedFlow":false,"answered":[],"left":[],
             "hasNoPendant":false,"skippedAccesses":["notifications"]}
            """
        let data = setup.utf8.map { String(format: "%02x", $0) }.joined()
        launch("S1", extraArguments: ["-onboarding", "<\(data)>", "-fakePendant", "neverSetUp"])
        let guide = "pendant.lightGuide.open"
        tap(guide)
        let clock = app.descendants(matching: .any).matching(
            NSPredicate(format: "label CONTAINS %@", "Waiting for its clock")
        ).firstMatch
        poll("the slow red blink is visible inline") { clock.isHittable }
        tap(guide)
        vanishes(clock, "the guide folds away without leaving setup")
        appears(app.buttons["Pair Omi"], "pairing stays available")
    }
}
