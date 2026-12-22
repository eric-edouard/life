import XCTest

/// NP1: a pushed page closes by a swipe right, from the screen's edge or from anywhere on it
/// (`native-push-pages`), on both tabs; its Back closes it too.
@MainActor internal final class NP1SwipeBackTests: FlowTest {
    /// Where a swipe starts across the screen: its edge, its middle.
    private static let starts: [Double] = [0, 0.5]
    private static let end: Double = 0.95
    /// Beside a chat's last message: a bubble's own swipe replies.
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
            appears(page, "Ben's chat")
            swipeRight(from: start)
            vanishes(page, "Ben's chat, swiped away from \(start)")
        }
        row.tap()
        appears(page, "Ben's chat")
        goBack("Ben's chat")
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
        for start in Self.starts {
            tap(AID.settingsArea("automation"))
            appears(back, "the settings page")
            swipeRight(from: start)
            vanishes(back, "the settings page, swiped away from \(start)")
        }
    }

    internal func testAChatOpenedFromSearchClosesByASwipe() {
        launch("MS3")
        tap(AID.messagingTab)
        let field: XCUIElement = app.searchFields.firstMatch
        appears(field, "the search field")
        field.tap()
        app.typeText("Ben")
        let hit: XCUIElement =
            app.buttons.matching(NSPredicate(format: "label BEGINSWITH %@", "Ben, Ben, WhatsApp")).firstMatch
        let page: XCUIElement = element(AID.chatPage)
        for start in Self.starts {
            appears(hit, "Ben's chat in the answers")
            hit.tap()
            appears(page, "Ben's chat")
            swipeRight(from: start)
            vanishes(page, "Ben's chat, swiped away from \(start)")
        }
    }

    deinit { _ = () }
}
