import XCTest

@MainActor final class OmiSetupTests: FlowTest {
    private static var pendantOnboardingHex: String {
        // Setup left on its pendant page, scoped to this launch.
        let setup = """
            {"isBegun":true,"hasCompletedFlow":false,"answered":[],"left":[],
             "hasNoPendant":false,"skippedAccesses":["notifications"],"page":"pendant"}
            """
        return setup.utf8.map { String(format: "%02x", $0) }.joined()
    }

    /// Setup's pendant page, on the model he picks.
    private func pickOmi(pendant: String) {
        launch("S1", extraArguments: ["-onboarding", "<\(Self.pendantOnboardingHex)>", "-fakePendant", pendant])
        appears(text("Do you wear a pendant?"), "setup comes back to its pendant page")
        tap(AID.dayMoment("omi"))
    }

    func testAnOmiPairsInSetup() {
        pickOmi(pendant: "omiNeverSetUp")
        appears(text("Your pendant is connected"), "the Omi pairs", within: 30)
        let next = app.buttons["Next"]
        appears(next, "Next, once paired")
        XCTAssertFalse(element(AID.dayLater).exists, "nothing is left for later once it is connected")
    }

    func testReadLightGuideWhileLooking() {
        pickOmi(pendant: "lookingForUnknown")
        let guide = "pendant.lightGuide.open"
        tap(guide)
        let clock = app.descendants(matching: .any).matching(
            NSPredicate(format: "label CONTAINS %@", "Waiting for its clock")
        ).firstMatch
        poll("the slow red blink is visible inline") { clock.isHittable }
        tap(guide)
        vanishes(clock, "the guide folds away without leaving setup")
        appears(text("Looking for your Omi"), "the search goes on")
    }

    /// Bluetooth off vs Bluetooth permission denied must show distinct guidance and actions.
    func testBluetoothOffVsDeniedGuidance() {
        launch("H1", open: "life://open?screen=pendant", extraArguments: ["-fakePendant", "bluetoothOff"])
        appears(element("pendant.sheet"), "the Pendant sheet")
        tap("pendant.settings.section")
        tap(AID.settingsMore("pendant"))
        tap("pendant.replace")
        let replaceNow = app.buttons["Replace now"]
        appears(replaceNow, "Replace now confirmation button")
        replaceNow.tap()
        appears(element("pendant.pairSheet"), "the pairing sheet with Bluetooth off")
        appears(text("open Settings › Bluetooth"), "Bluetooth off guidance")
        let pairOpenSettings = app.buttons.matching(
            NSPredicate(format: "identifier == %@ AND label == %@", "pendant.pairSheet", "Open Settings")
        ).firstMatch
        XCTAssertFalse(pairOpenSettings.exists, "Bluetooth off must not offer app Settings button in pair sheet")
        app.terminate()

        launch("H1", open: "life://open?screen=pendant", extraArguments: ["-fakePendant", "bluetoothUnauthorized"])
        appears(element("pendant.sheet"), "the Pendant sheet with Bluetooth denied")
        appears(text("Bluetooth is off for Life"), "Pendant sheet Bluetooth permission denied guidance")
        tap("pendant.settings.section")
        tap(AID.settingsMore("pendant"))
        tap("pendant.replace")
        let replaceDenied = app.buttons["Replace now"]
        appears(replaceDenied, "Replace now confirmation button (Bluetooth denied)")
        replaceDenied.tap()
        appears(element("pendant.pairSheet"), "the pairing sheet with Bluetooth denied")
        appears(text("for Life"), "Bluetooth permission denied guidance in pair sheet")
        appears(app.buttons["Open Settings"], "Open Settings action for Bluetooth denied")
        appears(app.buttons["Try again"], "Try again action for Bluetooth denied")
    }

    /// Pairing with no known pendant kind must never imply Limitless-specific LED advice.
    func testUnknownAccessoryNeverImpliesLimitlessLED() {
        launch("H1", open: "life://open?screen=pendant", extraArguments: ["-fakePendant", "lookingForUnknown"])
        appears(element("pendant.sheet"), "the Pendant sheet")
        let pair = app.buttons["Pair a pendant"]
        appears(pair, "Pair a pendant")
        pair.tap()
        appears(element("pendant.pairSheet"), "the pairing sheet")
        appears(text("Looking nearby"), "active scan for unknown accessory")
        XCTAssertFalse(
            text("steady blue").exists,
            "unknown accessory scan must never imply Limitless steady-blue LED advice")
        let showGuide = app.buttons["Show light guide"]
        appears(showGuide, "Show light guide chip")
        showGuide.tap()
        appears(text("Choose a pendant"), "neutral model picker shown when pendant kind is unknown")
        XCTAssertFalse(
            text("steady blue").exists,
            "unknown accessory light guide must not assume Limitless before user picks a model")
    }

    /// Settings no read had reached before pairing are read once Paired, so what transcription still needs shows there.
    func testPairedReadsWhatTranscriptionStillNeeds() {
        launch("PP1", open: "life://open?screen=pendant", extraArguments: ["-fakePendant", "neverSetUp"])
        appears(element("pendant.sheet"), "the Pendant sheet")
        poll("the launch's settings read, unanswered") {
            self.calls().contains { $0["tool"] as? String == "read_settings" }
        }
        step(1)
        let pair = app.buttons["Pair a pendant"]
        appears(pair, "Pair a pendant")
        pair.tap()
        appears(text("Cloud transcription"), "the transcription step under Paired", within: 30)
    }

    /// Eligible Omi firmware update in onboarding requires explicit consent, shows progress, and verifies install.
    func testOmiUpdateConsentAndProgressInOnboarding() {
        pickOmi(pendant: "omiOldFirmware")
        appears(element("pendant.omiUpdate.title"), "Omi firmware update card")
        appears(text("3.0.19"), "current Omi firmware version")
        let updateNow = element("pendant.omiUpdate.start")
        appears(updateNow, "explicit Update now consent button")
        updateNow.tap()
        appears(element("pendant.omiUpdate.progress"), "Omi firmware upload progress bar", within: 15)
        XCTAssertFalse(element(AID.dayLater).exists, "no way out while the pendant is being written")
        appears(text("Your pendant is connected"), "it comes back updated, and setup goes on", within: 30)
    }

    /// A pendant still sending older recordings says so and gives his iPhone instead; a known voice goes back to where
    /// Hey Life stands, never to a dead end.
    func testHeyLifeBacklogEscapeAndCancel() {
        launch("OV1", open: "life://open?screen=settings", extraArguments: ["-fakePendant", "firstSync"])
        openPendantRecording()
        appears(text("Teach Life your voice"), "the reading's own page")
        tap(AID.dayAct)
        appears(text("Your pendant is catching up"), "older recordings first, said as such")
        appears(element(AID.heyLifePendantWait), "it starts by itself")
        tap(AID.dayQuiet)
        // The test phone may refuse the microphone: then the page says so, and still no longer waits for the pendant.
        let iPhoneTookOver = app.staticTexts.matching(
            NSPredicate(
                format: "label CONTAINS %@ OR label == %@", "Your iPhone is listening.", "Turn on the microphone"))
        appears(iPhoneTookOver.firstMatch, "the iPhone instead of a pendant still syncing")
        app.terminate()

        launch("OV2", open: "life://open?screen=settings", extraArguments: ["-fakePendant", "healthyRecording"])
        openPendantRecording()
        appears(text("Add another sample"), "his voice being known, another sample")
        let cancel = app.buttons["Cancel"]
        appears(cancel, "the recording's way out")
        cancel.tap()
        appears(app.buttons["Add a voice sample"], "back where Hey Life stands, with the way to add one")
    }

    private func openPendantRecording() {
        tap(AID.settingsArea("pendant"))
        tap(AID.settingsMore("pendant"))
        for row in ["Voice recognition", "Record with your pendant"] {
            let button = app.buttons.containing(NSPredicate(format: "label BEGINSWITH %@", row)).firstMatch
            appears(button, row)
            button.tap()
        }
    }
}
