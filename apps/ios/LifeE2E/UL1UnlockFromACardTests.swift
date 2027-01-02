import XCTest

/// UL1: an unlock card on a phone that doesn't keep the computer's password, as after a move to a new iPhone. It says so
/// before the tap, asks for the password there, then unlocks and answers by itself. Face ID and the kept password are
/// the test's own (`-e2eFaceID`), the password made up.
@MainActor final class UL1UnlockFromACardTests: FlowTest {
    private static let setUpFirst = "Set up Unlock on this iPhone first"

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
        appears(password, "the sheet again")
        password.tap()
        if !app.keyboards.firstMatch.waitForExistence(timeout: 3) { password.tap() }
        password.typeText("made-up-pass")
        shoot("2 sheet")
        app.keyboards.buttons["Done"].firstMatch.tap()
        // No second tap on Unlock: it goes on by itself.
        poll("unlocked") { unlocks() == ["started", "finished"] }
        poll("answered once") { answers().count == 1 }
        XCTAssertEqual(calls().filter { $0["faceID"] != nil }.count, 2, "one check to keep it, one to unlock")
        shoot("3 after")
    }

    private func openTheUnlockCard() {
        launch("UL1", extraArguments: ["-e2eFaceID", "YES"])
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
