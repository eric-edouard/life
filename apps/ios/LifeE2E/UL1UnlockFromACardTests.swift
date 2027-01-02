import XCTest

/// UL1: an unlock card on a phone that doesn't keep the computer's password, as after a move to a new iPhone. It says so
/// before the tap, asks for the password there, then unlocks and answers by itself. Face ID and the kept password are
/// the test's own (`-e2eFaceID`), the password made up.
@MainActor final class UL1UnlockFromACardTests: FlowTest {
    private static let setUpFirst = "Set up Unlock on this iPhone first"
    /// Unlocking goes over the encrypted link and nowhere else.
    private static let ownFaceID = ["-e2eFaceID", "YES", "-e2eMacLink", "YES"]

    func testTheTapAsksForThePasswordThenUnlocksAndAnswers() {
        openTheUnlockCard()
        shoot("1 card")
        let pill = element(AID.askAnswer(Self.ask, "unlock")).frame
        tap(AID.askAnswer(Self.ask, "unlock"))
        let password = app.secureTextFields["Your computer’s password"]
        appears(password, "the password's sheet")
        XCTAssertTrue(answers().isEmpty && unlocks().isEmpty, "nothing sent before the password")

        // Closed: nothing sent, the card still his, at the same place.
        app.buttons["Close"].firstMatch.tap()
        vanishes(password, "the sheet, closed")
        appears(text(Self.setUpFirst), "the line, still there")
        XCTAssertEqual(element(AID.askAnswer(Self.ask, "unlock")).frame, pill, "nothing moved")
        XCTAssertTrue(answers().isEmpty && unlocks().isEmpty, "nothing sent once closed")

        tap(AID.askAnswer(Self.ask, "unlock"))
        typeThePassword()
        // No second tap on Unlock: it goes on by itself, over the encrypted link.
        poll("unlocked") { unlocks() == ["started", "finished"] }
        poll("answered once") { answers().count == 1 }
        XCTAssertEqual(calls().filter { $0["faceID"] != nil }.count, 2, "one check to keep it, one to unlock")
        vanishes(element(AID.askAnswer(Self.ask, "unlock")), "the answered card, left by itself")
        shoot("3 after")
    }

    /// Setup on a new phone asks for it after saved logins; kept, the page says so and nothing was unlocked.
    func testSetupAsksANewPhoneForThePassword() {
        // All else left for later, so it comes whether the computer's settings are read before setup shows or after.
        let setup = """
            {"isBegun":true,"hasCompletedFlow":false,"answered":[],"left":[],
             "hasNoPendant":true,"skippedAccesses":[],"page":"unlock",
             "laterPages":["health","notifications","place","pendant","voice","recording_privacy","logins"]}
            """
        let record = setup.utf8.map { String(format: "%02x", $0) }.joined()
        launch("UL1", extraArguments: Self.ownFaceID + ["-onboarding", "<\(record)>"])
        let setUp = app.buttons["Set up Unlock"]
        appears(setUp, "setup's Unlock page")
        appears(app.buttons["Not now"], "its way past")
        shoot("4 setup")
        setUp.tap()
        typeThePassword()
        appears(text("This iPhone has the key"), "the page, done")
        XCTAssertTrue(unlocks().isEmpty, "setup unlocks nothing")
        vanishes(setUp, "its button, once kept")
        let next = app.buttons["Next"]
        poll("Next, to go on") { next.isHittable }
        shoot("5 setup done")
        next.tap()
        vanishes(text("This iPhone has the key"), "the page, left")
    }

    private func typeThePassword() {
        let password = app.secureTextFields["Your computer’s password"]
        appears(password, "the password's sheet")
        password.tap()
        if !app.keyboards.firstMatch.waitForExistence(timeout: 3) { password.tap() }
        password.typeText("made-up-pass")
        shoot("2 sheet")
        app.keyboards.buttons["Done"].firstMatch.tap()
    }

    private func openTheUnlockCard() {
        launch("UL1", extraArguments: Self.ownFaceID)
        appears(field, "the thread")
        openCard()
        appears(element(AID.askAnswer(Self.ask, "unlock")), "the card")
        XCTAssertTrue(text(Self.setUpFirst).exists, "the line is there with the card, not after it")
    }

    private func unlocks() -> [String] { calls().compactMap { $0["unlock"] as? String } }

    private func shoot(_ name: String) {
        let shot = XCTAttachment(screenshot: app.screenshot())
        (shot.name, shot.lifetime) = (name, .keepAlways)
        add(shot)
    }
}
