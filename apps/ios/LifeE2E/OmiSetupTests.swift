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
        appears(text("Bluetooth is off"), "Bluetooth off guidance")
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

    /// Voice setup surfaces live backlog sync progress with immediate iPhone escape, and ready screen shows live wake
    /// check + non-blocking Done (plus notification prompt when notifications aren't authorized).
    func testVoiceSetupBacklogEscapeAndNotificationPrompt() {
        launch("OV1", open: "life://open?screen=settings", extraArguments: ["-fakePendant", "firstSync"])
        tap(AID.settingsArea("pendant"))
        tap(AID.settingsMore("pendant"))
        let yourVoice = app.buttons.containing(NSPredicate(format: "label BEGINSWITH %@", "Voice recognition"))
            .firstMatch
        appears(yourVoice, "Voice recognition row in Settings")
        yourVoice.tap()
        let record = app.buttons.containing(NSPredicate(format: "label BEGINSWITH %@", "Record with your pendant"))
            .firstMatch
        appears(record, "Record with your pendant")
        record.tap()
        let readiness = element("ownerVoice.pendantReadiness")
        appears(readiness, "live pendant readiness on prompt")
        poll("pending backlog surfaces live sync count on prompt") {
            readiness.label.contains("Syncing earlier audio")
        }
        let startWithPendant = app.buttons["Start with pendant"]
        appears(startWithPendant, "Start with pendant button")
        startWithPendant.tap()
        let starting = element("ownerVoice.pendantStarting")
        appears(starting, "pendant starting sync progress while draining backlog")
        poll("pendant starting state shows active backlog sync") {
            starting.label.contains("Syncing earlier audio") || self.text("Syncing earlier audio").exists
        }
        let usePhone = element("ownerVoice.usePhoneInstead")
        appears(usePhone, "Record on iPhone instead escape while pendant prepares")
        usePhone.tap()
        vanishes(starting, "escaped pending pendant backlog into iPhone mic")
        appears(text("Speak now into your iPhone"), "positive iPhone recording state after escaping backlog")
        app.terminate()

        launch("OV2", open: "life://open?screen=settings", extraArguments: ["-fakePendant", "healthyRecording"])
        tap(AID.settingsArea("pendant"))
        tap(AID.settingsMore("pendant"))
        let yourVoiceReady = app.buttons.containing(NSPredicate(format: "label BEGINSWITH %@", "Voice recognition"))
            .firstMatch
        appears(yourVoiceReady, "Voice recognition row in Settings (ready)")
        yourVoiceReady.tap()
        let recordMore = app.buttons.containing(NSPredicate(format: "label BEGINSWITH %@", "Record with your pendant"))
            .firstMatch
        appears(recordMore, "Record with your pendant, his voice being known")
        recordMore.tap()
        let cancel = app.buttons["Cancel"]
        appears(cancel, "the recording's way out")
        cancel.tap()
        appears(text("Your voice is set up"), "voice ready screen")
        let enableFeedback = app.buttons["Enable instant feedback"]
        appears(enableFeedback, "Enable instant feedback button")
        enableFeedback.tap()
        appears(text("Instant feedback is on"), "instant feedback enabled state")
        appears(element("ownerVoice.liveWakeTest"), "non-blocking Try saying Hey Life card")
        appears(element("ownerVoice.notificationPrompt"), "inline notification permission prompt when not authorized")
        let done = app.buttons["Done"]
        appears(done, "Done remains immediately available")
        XCTAssertTrue(
            done.isEnabled && done.isHittable, "Done must never be blocked by live wake or notification prompt")
    }
}
