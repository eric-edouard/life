import XCTest

/// NP1: a pushed page closes by a swipe right, from the screen's edge or from anywhere on it
/// (`native-push-pages`), on both tabs; its Back closes it too.
@MainActor internal final class NP1SwipeBackTests: FlowTest {
    /// Where a swipe starts across the screen: its edge, its middle.
    private static let starts: [Double] = [0, 0.5]
    private static let end: Double = 0.95
    /// Mid-screen height: swipe-to-reply is right-to-left, so a rightward swipe pops even when started on a bubble.
    private static let height: Double = 0.6
    private static let hold: Double = 0.05

    private func swipeRight(from start: Double) {
        let finish: XCUICoordinate = app.coordinate(withNormalizedOffset: CGVector(dx: Self.end, dy: Self.height))
        app.coordinate(withNormalizedOffset: CGVector(dx: start, dy: Self.height))
            .press(forDuration: Self.hold, thenDragTo: finish)
    }

    internal func testAChatPageClosesByASwipe() {
        launch("MS3")
        tap(AID.messagingTab)
        let row: XCUIElement = app.buttons.matching(NSPredicate(format: "label BEGINSWITH %@", "Ben")).firstMatch
        let page: XCUIElement = element(AID.chatPage)
        for start in Self.starts {
            appears(row, "Ben's row")
            row.tap()
            appears(page, "its page")
            swipeRight(from: start)
            vanishes(page, "the chat, swiped away from \(start)")
        }
        appears(row, "Ben's row")
        row.tap()
        appears(page, "its page")
        let bubble: XCUIElement = app.staticTexts["See you at dinner at 8"].firstMatch
        appears(bubble, "a message bubble")
        let bubbleCenter: CGFloat = 0.5
        let bubbleMidY: Double = bubble.frame.midY / app.frame.height
        let bubbleFinish: XCUICoordinate = app.coordinate(
            withNormalizedOffset: CGVector(dx: Self.end, dy: bubbleMidY))
        bubble.coordinate(withNormalizedOffset: CGVector(dx: bubbleCenter, dy: bubbleCenter))
            .press(forDuration: Self.hold, thenDragTo: bubbleFinish)
        vanishes(page, "the chat, swiped back directly from a bubble")
        appears(row, "Ben's row")
        row.tap()
        appears(page, "its page")
        goBack("its page")
    }

    internal func testAnAskClosesByASwipe() {
        launch("MS3")
        for start in Self.starts {
            appears(text("Reply to Jade"), "Jade's ask")
            text("Reply to Jade").tap()
            appears(back, "the ask's page")
            swipeRight(from: start)
            vanishes(back, "the ask's page, swiped away from \(start)")
        }
    }

    /// Pages that push plainly, with no row to zoom back into: the system refuses their swipe if its Back is hidden.
    internal func testASettingsPageClosesByASwipe() {
        launch("SE1", open: "life://open?screen=settings")
        // Settings home has a Back of its own: its tile, gone and back again, tells the two pages apart.
        let tile: XCUIElement = element(AID.settingsArea("automation"))
        for start in Self.starts {
            tap(AID.settingsArea("automation"))
            vanishes(tile, "Settings home, under its page")
            swipeRight(from: start)
            appears(tile, "Settings home, its page swiped away from \(start)")
        }
    }

    /// One a link opens pushes plainly: its header is its own, with no system bar to carry the swipe, and goes with it.
    internal func testALinkedChatClosesByASwipeWithItsHeader() {
        let ref: String = MS3ChatWireTests.ben.addingPercentEncoding(withAllowedCharacters: .alphanumerics) ?? ""
        for start in Self.starts {
            launch("MS3", open: "life://open?ref=\(ref)")
            appears(element(AID.chatPage), "the chat page")
            appears(back, "its header")
            swipeRight(from: start)
            vanishes(element(AID.chatPage), "the chat, swiped away from \(start)")
            vanishes(back, "its header, gone with it")
        }
    }

    internal func testAChatClosesByASwipe() {
        launch("MS3")
        tap(AID.messagingTab)
        let row: XCUIElement = element(AID.chatRow)
        let page: XCUIElement = element(AID.chatPage)
        for start in Self.starts {
            appears(row, "the first chat in the list")
            row.tap()
            appears(page, "its page")
            swipeRight(from: start)
            vanishes(page, "the chat, swiped away from \(start)")
        }
    }

    deinit { _ = () }
}
