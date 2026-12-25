import XCTest

/// TS1: a sideways swipe goes between Life and Messaging at their roots, and a sent bubble rests under the session pill.
@MainActor internal final class TS1TabSwipeTests: FlowTest {
    private static let hold: Double = 0.05
    private static let bubblePadding: CGFloat = 14

    private var row: XCUIElement { app.buttons.matching(identifier: AID.chatRow).firstMatch }

    private func swipe(from start: Double, to end: Double, at height: Double = 0.55) {
        app.coordinate(withNormalizedOffset: CGVector(dx: start, dy: height))
            .press(
                forDuration: Self.hold,
                thenDragTo: app.coordinate(withNormalizedOffset: CGVector(dx: end, dy: height)))
    }

    private func isChosen(_ tab: String) -> Bool { element(tab).isSelected }

    private func keepShot(_ name: String) {
        let shot = XCTAttachment(screenshot: app.screenshot())
        shot.name = name
        shot.lifetime = .keepAlways
        add(shot)
    }

    internal func testASwipeGoesBetweenTheTabs() {
        launch("MS3")
        appears(field, "the thread")
        for _ in 0..<3 {
            swipe(from: 0.85, to: 0.15)
            poll("his chats, swiped to") { self.isChosen(AID.messagingTab) && self.row.isHittable }
            swipe(from: 0.15, to: 0.85)
            poll("Life, swiped back to") { self.isChosen(AID.lifeTab) && self.field.isHittable }
        }
        // Let go early, and the way with no tab: he stays where he is.
        swipe(from: 0.5, to: 0.4)
        swipe(from: 0.15, to: 0.85)
        Thread.sleep(forTimeInterval: 1)
        XCTAssertTrue(isChosen(AID.lifeTab))
        XCTAssertTrue(field.isHittable)
    }

    /// A row's own swipe is the other way, and closing it is not a swipe to Life.
    internal func testARowsSwipeStaysItsOwn() {
        launch("MS3")
        tap(AID.messagingTab)
        appears(row, "a chat")
        comesToRest(row)
        let archive = app.buttons["Archive"]
        let height = row.frame.midY / app.frame.height
        swipe(from: 0.7, to: 0.3, at: height)
        appears(archive, "the row's acts")
        comesToRest(archive)
        swipe(from: 0.2, to: 0.7, at: height)
        vanishes(archive, "the row's acts, closed")
        XCTAssertTrue(isChosen(AID.messagingTab))
    }

    internal func testASentBubbleRestsUnderThePill() {
        launch("Steer")
        appears(field, "the thread")
        field.tap()
        appears(app.keyboards.firstMatch, "the keyboard")
        field.typeText("Plan my week")
        app.buttons["Send"].tap()
        let bubble = text("Plan my week")
        appears(bubble, "his bubble")
        comesToRest(bubble)
        let pill = element(AID.sessionPill)
        let gap = bubble.frame.minY - Self.bubblePadding - pill.frame.maxY
        keepShot("pinned, \(gap) pt under a pill at \(pill.frame)")
        XCTAssertGreaterThanOrEqual(gap, 8, "\(pill.frame) \(bubble.frame)")
        XCTAssertLessThanOrEqual(gap, 60, "\(pill.frame) \(bubble.frame)")
    }
}
