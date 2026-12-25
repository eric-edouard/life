import XCTest

/// SR1: global search. This phone's chats show at once, his computer's messages follow, a result opens over the search
/// and Back finds it as it was; the field's ✕ leaves it. Made-up people and words only.
@MainActor internal final class SR1SearchTests: FlowTest {
    private var searchField: XCUIElement {
        app.textFields.matching(NSPredicate(format: "label BEGINSWITH 'Search'")).firstMatch
    }

    private func openSearch() {
        tap(AID.search)
        appears(searchField, "the search field")
        appears(app.keyboards.firstMatch, "the keyboard, up with it")
    }

    /// Native Back button (same as Settings and Pendant on iPhone and Duo).
    private func leaveSearch() {
        back.tap()
    }

    /// Asked from inside a chat, ✕ gives that chat back, never the list under it.
    internal func testLeavingASearchAskedFromAChatReturnsToTheChat() {
        launch("SR1")
        tap(AID.messagingTab)
        appears(element(AID.chatRow), "the chat list")
        app.descendants(matching: .any).matching(identifier: AID.chatRow).firstMatch.tap()
        appears(element(AID.chatPage), "a chat")
        openSearch()
        leaveSearch()
        vanishes(searchField, "the search, left")
        XCTAssertTrue(element(AID.chatPage).exists, "the chat it was asked from")
        back.tap()
        appears(element(AID.chatRow), "the chat list, one step back")
    }

    internal func testAMessageOpensItsChatAndBackKeepsTheResults() {
        launch("SR1")
        tap(AID.messagingTab)
        openSearch()
        // The field stands on the keyboard: nothing floats over the rows (the double inset of 25 Dec 2026).
        let gap: CGFloat = app.keyboards.firstMatch.frame.minY - searchField.frame.maxY
        XCTAssertLessThan(gap, 80, "the field, on the keyboard")
        searchField.typeText("dinner")
        appears(text("Who's in for dinner?"), "the chat this phone holds")
        let message: XCUIElement = text("See you at dinner at 8")
        appears(message, "the message his computer found")
        message.tap()
        appears(element(AID.chatPage), "its chat")
        back.tap()
        vanishes(element(AID.chatPage), "the chat, closed")
        appears(message, "the same results")
        XCTAssertEqual(searchField.value as? String, "dinner")
    }

    internal func testAChatFoundFromLifeOpensOverTheSearch() {
        launch("SR1")
        openSearch()
        searchField.typeText("dinner")
        let message: XCUIElement = text("See you at dinner at 8")
        appears(message, "the message his computer found")
        message.tap()
        appears(element(AID.chatPage), "its chat")
        back.tap()
        appears(message, "the same results, on Life")
        leaveSearch()
        appears(text("When is the dentist?"), "Life's thread, where he came from")
    }

    internal func testWhatWasOnTheScreenIsAskedOfLife() {
        for appearance in [XCUIDevice.Appearance.light, .dark] {
            XCUIDevice.shared.appearance = appearance
            launch("SR1")
            tap(AID.messagingTab)
            openSearch()
            searchField.typeText("trains")
            appears(text("On your screen"), "the section")
            appears(text("Safari · Trains"), "the window his computer showed")
            let shot = XCTAttachment(screenshot: app.screenshot())
            shot.name = appearance == .dark ? "on-your-screen-dark" : "on-your-screen-light"
            shot.lifetime = .keepAlways
            add(shot)
        }
        text("Safari · Trains").tap()
        vanishes(searchField, "the search, left")
        appears(text("About Safari · Trains: What was on my screen?"), "his ask, in Life's thread")
        appears(text("Dinner is on Friday at 8."), "Life's answer")
        poll("the ask, once") { self.calls().filter { $0["tool"] as? String == "ask_life" }.count == 1 }
    }

    internal func testAskingLifeFromSearchAsksInTheThread() {
        launch("SR2")
        openSearch()
        searchField.typeText("zebra")
        appears(text("Nothing found"), "nothing found, said once all has answered")
        tap(AID.searchAskLife)
        appears(text("Dinner is on Friday at 8."), "Life's answer, in the thread")
        vanishes(searchField, "the search, left")
        poll("the ask, once") { self.calls().filter { $0["tool"] as? String == "ask_life" }.count == 1 }
    }
}
