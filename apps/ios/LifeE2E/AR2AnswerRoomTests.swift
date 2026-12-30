import XCTest

/// Acceptance `#5`, `#6`, `#7`: the last owner bubble's bottom edge rests at a fixed distance below the visible top
/// regardless of bubble length, so the thinking line starts at the exact same y for a 1-line and a 10-line bubble.
/// The answer room persists across scroll up/back, leaving/returning, keyboard open, and never auto-follows a long
/// streamed answer.
@MainActor internal final class AR2AnswerRoomTests: FlowTest {
    internal func testAnswerRoomAcrossBubbleLengthsScrollLeaveKeyboardAndStream() {
        launch("AnswerRoom")
        poll("initial thread") { self.text("What should I pack?").exists }

        let oneLine = "Quick check on Tuesday?"
        let tenLines = [
            "Here is a longer note about the trip next week so the bubble wraps to many lines.",
            "First, check whether the early train on Tuesday still has quiet-car seats.",
            "Second, confirm the luggage locker hours near the south exit of the station.",
            "Third, remind me to bring the charger, the folding umbrella, and the printed pass.",
            "Fourth, see if the corner bakery opens before seven so we can grab coffee on the way.",
            "Fifth, compare the two return trains on Friday evening and pick the calmer one.",
        ].joined(separator: " ")

        // 1. Send 1-line bubble and hold on thinking/sending indicator.
        holdSlowAnswers()
        send(oneLine)
        let thinking = app.staticTexts.matching(
            NSPredicate(
                format: "label CONTAINS[c] %@ OR label CONTAINS[c] %@ OR label CONTAINS[c] %@ OR label CONTAINS[c] %@",
                "Sending", "Thinking", "Reading", "Reconnecting"
            )
        ).firstMatch
        appears(thinking, "thinking indicator for 1-line bubble")
        let bubble1 = text("Tuesday?")
        appears(bubble1, "1-line bubble")
        comesToRest(bubble1)
        let bubble1End = bubble1.frame.maxY
        let thinkingY1 = thinking.frame.minY
        keep("01-one-line-thinking")

        // 2. Short answer streams and settles: bubble end must not move.
        letSlowAnswersLand()
        let shortAnswer = text("Tuesday is free after two")
        appears(shortAnswer, "short answer")
        comesToRest(bubble1)
        XCTAssertEqual(
            bubble1.frame.maxY, bubble1End, accuracy: 1.0, "1-line bubble end did not move as short answer settled")
        keep("02-short-settled")

        // 3. Scroll far up, return to bottom, wait: room stays and bubble end returns to the same y.
        app.swipeDown(velocity: .fast)
        app.swipeDown(velocity: .fast)
        let jumpDown = app.buttons["Scroll to bottom"]
        if jumpDown.waitForExistence(timeout: 3) {
            jumpDown.tap()
        } else {
            app.swipeUp(velocity: .fast)
            app.swipeUp(velocity: .fast)
        }
        comesToRest(bubble1)
        Thread.sleep(forTimeInterval: 1.0)
        XCTAssertEqual(bubble1.frame.maxY, bubble1End, accuracy: 1.0, "room persisted after scrolling up and back")
        keep("03-after-scroll-back")

        // 4. Open keyboard while at bottom with short answer: bubble end stays put since answer fits.
        field.tap()
        appears(app.keyboards.firstMatch, "keyboard open")
        comesToRest(bubble1)
        XCTAssertEqual(bubble1.frame.maxY, bubble1End, accuracy: 1.0, "bubble end stayed put with keyboard open")
        keep("04-keyboard-open")
        app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.35)).tap()
        vanishes(app.keyboards.firstMatch, "keyboard closed")

        // 5. Leave the page (open Settings) and return: room persists.
        let settings = app.buttons["thread.settings"].firstMatch
        if settings.waitForExistence(timeout: 3) {
            settings.tap()
            Thread.sleep(forTimeInterval: 0.8)
            let back = app.buttons["Back"].firstMatch
            if back.waitForExistence(timeout: 3) {
                back.tap()
            } else {
                app.buttons["Close"].firstMatch.tap()
            }
            appears(bubble1, "returned to thread")
            comesToRest(bubble1)
            XCTAssertEqual(bubble1.frame.maxY, bubble1End, accuracy: 1.0, "room persisted after leaving and returning")
        }

        // 6. Medium answer lands, then open real keyboard IMMEDIATELY (no wait, no scroll): last line stays visible (#2/#7).
        send("List the five errands for Friday.")
        let mediumEnd = text("post office before four")
        appears(mediumEnd, "medium answer settled")
        field.tap()
        appears(app.keyboards.firstMatch, "keyboard over medium answer")
        comesToRest(mediumEnd)
        XCTAssertLessThanOrEqual(
            mediumEnd.frame.maxY, field.frame.minY + 2.0,
            "medium settled answer end (\(mediumEnd.frame.maxY)) must stay visible above composer (\(field.frame.minY))"
        )
        // Grow the composer by several lines while at the bottom: last line of medium answer must stay visible.
        let initialFieldHeight = field.frame.height
        field.typeText("First extra line\nSecond extra line\nThird extra line\nFourth extra line")
        comesToRest(mediumEnd)
        XCTAssertGreaterThan(field.frame.height, initialFieldHeight + 20.0, "composer grew by several lines")
        XCTAssertLessThanOrEqual(
            mediumEnd.frame.maxY, field.frame.minY + 2.0,
            "medium settled answer end (\(mediumEnd.frame.maxY)) must stay visible above grown composer (\(field.frame.minY))"
        )
        keep("04b-medium-keyboard-open")
        // Clear the draft so the next send starts clean.
        let clearAll = field.value as? String ?? ""
        if !clearAll.isEmpty {
            field.typeText(String(repeating: XCUIKeyboardKey.delete.rawValue, count: clearAll.count))
        }
        app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.35)).tap()
        vanishes(app.keyboards.firstMatch, "keyboard closed after medium answer")

        // 7. Send 10-line bubble and hold on thinking indicator: thinkingY and bubbleEnd must match 1-line within 1 pt.
        holdSlowAnswers()
        send(tenLines)
        appears(thinking, "thinking indicator for 10-line bubble")
        let bubble10 = text("calmer one")
        appears(bubble10, "10-line bubble")
        comesToRest(bubble10)
        let bubble10End = bubble10.frame.maxY
        let thinkingY10 = thinking.frame.minY
        keep("05-ten-line-thinking")

        XCTAssertEqual(
            bubble10End, bubble1End, accuracy: 1.0, "10-line bubble end (\(bubble10End)) matches 1-line (\(bubble1End))"
        )
        XCTAssertEqual(
            thinkingY10, thinkingY1, accuracy: 1.0, "10-line thinking y (\(thinkingY10)) matches 1-line (\(thinkingY1))"
        )

        // 7. Long streamed answer grows past the fold: bubble end must not move (no auto-follow) and no unread pill.
        letSlowAnswersLand()
        let longStart = text("Here is the full plan for the week")
        appears(longStart, "long answer start")
        Thread.sleep(forTimeInterval: 2.5)
        XCTAssertEqual(
            bubble10.frame.maxY, bubble10End, accuracy: 1.0,
            "bubble end stayed put while long answer streamed past fold")
        let unreadPill = app.buttons.matching(NSPredicate(format: "label CONTAINS %@", "new message")).firstMatch
        XCTAssertFalse(unreadPill.exists, "unread pill must not appear while viewing the answer under a tall bubble")
        keep("06-long-streamed-no-autofollow")
    }

    private func send(_ words: String) {
        field.tap()
        appears(app.keyboards.firstMatch, "keyboard")
        Thread.sleep(forTimeInterval: 0.3)
        field.typeText(words)
        app.buttons["Send"].tap()
    }

    private func keep(_ name: String) {
        let shot = XCTAttachment(screenshot: app.screenshot())
        (shot.name, shot.lifetime) = (name, .keepAlways)
        add(shot)
    }

    deinit { _ = () }
}
