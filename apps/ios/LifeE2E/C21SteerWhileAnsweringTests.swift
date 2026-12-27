import XCTest

/// Regression case `steer-while-answering` (#2321): while Life still answers, the field stays open. Empty, it shows
/// Stop beside the microphone; his words turn it back to Send, which sends them at once to steer the answer under way.
@MainActor final class C21SteerWhileAnsweringTests: FlowTest {
    func testSteerWhileAnswering() {
        launch("Steer")
        appears(field, "the thread")
        field.tap()
        // Keys typed before the keyboard is up are lost.
        appears(app.keyboards.firstMatch, "the keyboard")
        field.typeText("Plan my week")
        app.buttons["Send"].tap()
        let stop = app.buttons["Stop"]
        appears(stop, "Stop, while Life answers")
        appears(app.buttons["Dictate"], "dictation stays available for a follow-up")
        poll("his question is visible above the composer") {
            text("Plan my week").isHittable && text("Plan my week").frame.maxY <= self.field.frame.minY
        }
        appears(text("Checking your schedule"), "the activity while waiting for words")
        field.tap()
        if !app.keyboards.firstMatch.waitForExistence(timeout: 3) { field.tap() }
        field.typeText("Skip Friday")
        vanishes(stop, "Stop, once he wrote")
        app.buttons["Send"].tap()
        poll("his words reached Life while it answered") { asks().count == 2 }
        XCTAssertEqual(asks(), ["Plan my week", "Skip Friday"])
        // The reply follows both questions, even when the steer settles first.
        let order = calls().compactMap { call -> String? in
            call["note"] as? String == "paced answer ended" ? "ended" : call["words"] as? String
        }
        XCTAssertEqual(Array(order.prefix(2)), ["Plan my week", "Skip Friday"])
        poll("the shared answer is below the follow-up") {
            let question = self.text("Skip Friday")
            let answer = self.text("Here is a first")
            return question.exists && answer.exists && answer.frame.minY >= question.frame.maxY
        }
        vanishes(stop, "the shared answer settled")
        XCTAssertGreaterThanOrEqual(text("Here is a first").frame.minY, text("Skip Friday").frame.maxY)
    }

    private func asks() -> [String] {
        calls().filter { $0["tool"] as? String == "ask_life" }.compactMap { $0["words"] as? String }
    }
}

@MainActor final class ComposerPhotosTests: FlowTest {
    /// Run on a simulator with the sample Photos library.
    func testOneAddAttachesTheSelectedPhoto() {
        launch("Steer")
        attachAPhoto()
        XCTAssertFalse(calls().contains { $0["tool"] as? String == "ask_life" })
    }

    /// Acceptance #20: long words under a photo grow the composer upward. The words never cover the photo, and the keys
    /// stay where they were, over the keyboard.
    func testLongWordsUnderAPhotoGrowTheComposerUpward() {
        launch("Steer", extraArguments: ["-e2eKeepAnimations", "YES"])
        attachAPhoto()
        tapAtRest(field)
        keyboardComesUp("the software keyboard")
        app.typeText("One")
        let (photo, send) = (app.buttons["Remove Photo.jpg"], app.buttons["Send"])
        poll("send key") { send.isHittable }
        comesToRest(send)
        let (keysY, photoY) = (send.frame.maxY, photo.frame.minY)
        for lines in 2...6 {
            app.typeText("\nmore")
            comesToRest(send)
            XCTAssertEqual(send.frame.maxY, keysY, accuracy: 1, "\(lines) lines: the keys stay put")
            XCTAssertLessThanOrEqual(field.frame.maxY, send.frame.minY + 1, "\(lines) lines: words over the keys")
            // The remove key's touch area starts at the photo's top: a photo is 88 points tall.
            XCTAssertGreaterThanOrEqual(
                field.frame.minY, photo.frame.minY + 88, "\(lines) lines: words under the photo")
        }
        XCTAssertLessThan(photo.frame.minY, photoY - 60, "the photo rose with the words")
        XCTAssertLessThan(send.frame.maxY, app.keyboards.firstMatch.frame.minY)
    }

    private func attachAPhoto() {
        appears(field, "Life composer")
        tapAtRest(app.buttons["Add photos or files"])
        tapAtRest(app.buttons["Photos"].firstMatch)
        let add = element("photos.add")
        appears(add, "a fresh selection")
        XCTAssertFalse(add.isEnabled)
        let photo = app.images.matching(NSPredicate(format: "label BEGINSWITH %@", "Photo,")).firstMatch
        appears(photo, "a photo in the simulator library")
        // The picker's grid is the Photos service's own process: on iOS 26.5 XCTest calls its cells "not hittable" while
        // they sit in plain view, so the tap goes to the cell's middle; Add turning on below proves it selected.
        tapMiddle(of: photo)
        poll("selecting a photo enables the composer's Add button") { add.isEnabled }
        XCTAssertGreaterThan(add.frame.minY, photo.frame.maxY)
        poll("the sheet's Add button stays reachable") { add.isHittable }
        tapAtRest(add)
        vanishes(add, "the dismissed picker")
        appears(app.buttons["Remove Photo.jpg"], "the selected photo in the composer")
    }

    func testPhotosCanBeCancelledAndReopenedWithFilesAvailable() {
        launch("Steer")
        appears(field, "Life composer")
        for _ in 0..<2 {
            tapAtRest(app.buttons["Add photos or files"])
            tapAtRest(app.buttons["Photos"].firstMatch)
            let add = element("photos.add")
            appears(add, "a fresh selection")
            XCTAssertFalse(add.isEnabled)
            XCTAssertTrue(app.buttons["Choose from Files"].isHittable)
            // Nothing of the sheet sits under the clock (22 Dec 2026).
            XCTAssertGreaterThan(app.buttons["Cancel"].firstMatch.frame.minY, app.frame.midY)
            tapAtRest(app.buttons["Cancel"].firstMatch)
            vanishes(add, "the dismissed picker")
        }
        XCTAssertFalse(calls().contains { $0["tool"] as? String == "ask_life" })
    }
}
