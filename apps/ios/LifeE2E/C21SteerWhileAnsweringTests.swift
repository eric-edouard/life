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
        write("Plan my week")
        app.buttons["Send"].tap()
        let stop = app.buttons["Stop"]
        appears(stop, "Stop, while Life answers")
        appears(app.buttons["Dictate"], "dictation stays available for a follow-up")
        poll("his question is visible above the composer") {
            text("Plan my week").isHittable && text("Plan my week").frame.maxY <= self.field.frame.minY
        }
        appears(text("Checking your schedule"), "the activity while waiting for words")
        let said = text("Here is a first look at your week.")
        appears(said, "Life's first words")
        field.tap()
        if !app.keyboards.firstMatch.waitForExistence(timeout: 3) { field.tap() }
        write("Skip Friday")
        vanishes(stop, "Stop, once he wrote")
        app.buttons["Send"].tap()
        poll("his words reached Life while it answered") { asks().count == 2 }
        XCTAssertEqual(asks(), ["Plan my week", "Skip Friday"])
        // Regression case `messages-keep-their-order`: what Life had said stays above his message, its answer comes under it.
        let (first, second) = (text("Plan my week"), text("Skip Friday"))
        poll("his message comes after what Life had said") {
            first.exists && said.exists && second.exists && said.frame.minY >= first.frame.maxY
                && second.frame.minY >= said.frame.maxY
        }
        keep("his-message-after-lifes-words")
        let gap = said.frame.minY - first.frame.maxY
        let room = second.frame.minY - said.frame.maxY
        let answer = text("Friday is free now.")
        appears(answer, "the answer to his second message")
        XCTAssertGreaterThanOrEqual(answer.frame.minY, second.frame.maxY)
        XCTAssertLessThanOrEqual(said.frame.maxY, second.frame.minY)
        XCTAssertEqual(said.frame.minY - first.frame.maxY, gap, accuracy: 1, "Life's words stay where they were")
        vanishes(stop, "both settled", within: 40)
        poll("the marks under both answers") { app.buttons.matching(identifier: AID.answerCopy).count >= 2 }
        XCTAssertEqual(
            second.frame.minY - said.frame.maxY, room, accuracy: 1, "his message stays as the answer over it settles")
        XCTAssertGreaterThanOrEqual(answer.frame.minY, second.frame.maxY)
        XCTAssertLessThanOrEqual(said.frame.maxY, second.frame.minY)
        keep("both-in-order")
    }

    /// Types `words` until the field holds them: a busy simulator drops keys.
    private func write(_ words: String) {
        for _ in 0..<4 {
            field.typeText(words)
            let held = field.value as? String ?? ""
            if held == words { return }
            field.typeText(String(repeating: XCUIKeyboardKey.delete.rawValue, count: held.count + 8))
        }
        XCTFail("The simulator never typed: \(words)")
    }

    private func asks() -> [String] {
        calls().filter { $0["tool"] as? String == "ask_life" }.compactMap { $0["words"] as? String }
    }

    private func keep(_ name: String) {
        let shot = XCTAttachment(screenshot: app.screenshot())
        shot.name = name
        shot.lifetime = .keepAlways
        add(shot)
    }
}

@MainActor final class ComposerPhotosTests: FlowTest {
    /// Run on a simulator with the sample Photos library.
    func testOneAddAttachesTheSelectedPhoto() {
        launch("Steer")
        attachAPhoto()
        XCTAssertFalse(calls().contains { $0["tool"] as? String == "ask_life" })
    }

    /// Regression: iOS offers a bottom bar about half the room over the keyboard. Words longer than that covered the
    /// photo and pushed the keys out of the field; they scroll in the room left between the two.
    func testLongWordsUnderAPhotoStayBetweenItAndTheKeys() {
        launch("Steer", extraArguments: ["-e2eKeepAnimations", "YES"])
        attachAPhoto()
        tapAtRest(field)
        keyboardComesUp("the software keyboard")
        app.typeText("One")
        let (photo, send) = (app.buttons["Remove Photo.jpg"], app.buttons["Send"])
        poll("send key") { send.isHittable }
        comesToRest(send)
        let keysY = send.frame.maxY
        app.typeText(String(repeating: "\nmore", count: 7))
        comesToRest(send)
        XCTAssertEqual(send.frame.maxY, keysY, accuracy: 3, "the keys stay put")
        XCTAssertLessThanOrEqual(field.frame.maxY, send.frame.minY + 1, "words over the keys")
        // The remove key's touch area starts at the photo's top: a photo is 88 points tall.
        XCTAssertGreaterThanOrEqual(field.frame.minY, photo.frame.minY + 88, "words under the photo")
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
