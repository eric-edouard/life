import XCTest

/// AR1: one tap on Run once starts at most one approval, and a form coming back on screen never starts one. Face ID and
/// the kept password are the test's own (`-e2eFaceID`), the password made up.
@MainActor final class AR1RunOnceTests: FlowTest {
    func testAFormBackAfterCancelAndARefusedNoStartsNothing() {
        openTheCardWithAKeptPassword()
        cancelTheNextFaceID()
        tap(AID.askAnswer(Self.ask, "run-once"))
        poll("his tap asked Face ID") { faceIDs() == 2 }
        tap(AID.askAnswer(Self.ask, "no"))
        poll("his No, asked of Life") { !answers().isEmpty }
        // Not answerable while the No is on its way, answerable again once Life refused it.
        expectNothingStarted("after a refused No")
        aNewTapStartsExactlyOne()
    }

    func testAFormBackAfterAnotherDeviceAnsweredStartsNothing() {
        openTheCardWithAKeptPassword()
        cancelTheNextFaceID()
        tap(AID.askAnswer(Self.ask, "run-once"))
        poll("his tap asked Face ID") { faceIDs() == 2 }
        // Answered on another device, then open again.
        step(2)
        vanishes(element(AID.adminRun(Self.ask)), "the form")
        step(1)
        expectNothingStarted("after the card came back")
        aNewTapStartsExactlyOne()
    }

    /// The card stops being answerable while it runs, then is his again on the same page, its answers built anew: a
    /// form that comes on screen, with a password now kept, waits for his tap.
    func testAFormBuiltAnewStartsNothing() {
        typeThePasswordAndRunOnce(rebuilding: true)
        vanishes(element(AID.adminRun(Self.ask)), "the form, while it runs")
        step(1)
        // An approval the form started by itself would ask Face ID as soon as it is back.
        Thread.sleep(forTimeInterval: 3)
        XCTAssertEqual(faceIDs(), 1, "no Face ID without a tap")
        XCTAssertEqual(adminRuns(), 1, "no send without a tap")
        appears(element(AID.adminRun(Self.ask)), "the form, back")
        tap(AID.adminRun(Self.ask))
        poll("sent again") { adminRuns() == 2 }
        XCTAssertEqual(faceIDs(), 2)
    }

    /// He types the password once, Face ID, sent and kept; then the card opened anew, still to answer.
    private func openTheCardWithAKeptPassword() {
        typeThePasswordAndRunOnce()
        goBack("the ask")
        step(1)
        // By its row: `openCard` would relaunch the app, and the kept password with it.
        tap(AID.askRow(Self.ask))
        appears(element(AID.askAnswer(Self.ask, "run-once")), "the card, open again")
        XCTAssertEqual(faceIDs(), 1)
    }

    private func typeThePasswordAndRunOnce(rebuilding: Bool = false) {
        // Animations on: with them off the form's fade out never ends, so the form is never built anew.
        let rebuild = rebuilding ? ["-e2eRebuildCards", "YES"] : []
        launch("AR1", extraArguments: ["-e2eFaceID", "YES", "-e2eKeepAnimations", "YES"] + rebuild)
        appears(field, "the thread")
        step(1)
        openCard()
        tap(AID.askAnswer(Self.ask, "run-once"))
        let password = app.secureTextFields["Computer password"]
        appears(password, "the form's password")
        password.tap()
        // A tap while the form still fades in doesn't reach the field.
        if !app.keyboards.firstMatch.waitForExistence(timeout: 3) { password.tap() }
        password.typeText("made-up-pass")
        tap(AID.adminRun(Self.ask))
        poll("sent") { adminRuns() == 1 }
    }

    private func cancelTheNextFaceID() { faceID("cancel") }

    private func faceID(_ says: String) {
        let file = URL(filePath: "/tmp/voice-e2e/\(type(of: self))/faceid")
        XCTAssertNoThrow(try says.write(to: file, atomically: true, encoding: .utf8))
    }

    private func expectNothingStarted(_ when: String) {
        appears(element(AID.adminRun(Self.ask)), "the form \(when)")
        // An approval the form started by itself would ask Face ID at once.
        Thread.sleep(forTimeInterval: 2)
        XCTAssertEqual(faceIDs(), 2, "no Face ID \(when)")
        XCTAssertEqual(adminRuns(), 1, "no send \(when)")
    }

    private func aNewTapStartsExactlyOne() {
        faceID("match")
        tap(AID.adminRun(Self.ask))
        poll("sent again") { adminRuns() == 2 }
        Thread.sleep(forTimeInterval: 2)
        XCTAssertEqual(faceIDs(), 3)
        XCTAssertEqual(adminRuns(), 2)
    }

    private func faceIDs() -> Int { calls().filter { $0["faceID"] != nil }.count }

    private func adminRuns() -> Int { calls().filter { $0["adminRun"] != nil }.count }
}
