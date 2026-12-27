import XCTest

/// SR1: the Search tab. This phone's own finds show at once and his computer's join them by kind; a result opens and Back
/// finds the search as it was. Made-up people and words only.
@MainActor internal final class SR1SearchTests: FlowTest {
    private var searchField: XCUIElement { app.textFields["Search your life"].firstMatch }
    /// The system's Back: named after the tab it goes back to, or "Back" in the Duo's rail.
    private var backToSearch: XCUIElement { app.buttons["BackButton"].firstMatch }
    private var tab: XCUIElement { app.buttons.matching(identifier: AID.searchTab).firstMatch }

    private func openSearch(typing words: String? = nil) {
        appears(tab, "the Search tab")
        tab.tap()
        appears(searchField, "the search field")
        guard let words else { return }
        searchField.tap()
        appears(app.keyboards.firstMatch, "the keyboard")
        // Letter by letter: a burst of 150 a second loses its last ones before a cold app ever gets them.
        for letter in words { searchField.typeText(String(letter)) }
        poll("every letter he typed") { self.searchField.value as? String == words }
    }

    /// The tab first, its field where the other tabs have theirs; the keyboard on a second tap.
    internal func testTheFieldStaysPutAndASecondTapTakesTheKeyboard() {
        launch("SR1")
        tap(AID.messagingTab)
        let chats = app.textFields["Search chats or messages"].firstMatch
        appears(chats, "Messaging's field")
        let place = chats.frame
        let tabPlace = tab.frame
        openSearch()
        XCTAssertFalse(app.keyboards.firstMatch.exists, "the keyboard, before he asks for it")
        XCTAssertEqual(searchField.frame.midY, place.midY, accuracy: 1, "the field, at the same height")
        XCTAssertEqual(tab.frame, tabPlace, "the tabs, at the same place")
        appears(text("Search your life"), "what it finds, said the first time")
        shot("first time")
        tab.tap()
        appears(app.keyboards.firstMatch, "the keyboard, on the second tap")
        // The field stands on the keyboard: nothing floats over the rows (the double inset of 25 Dec 2026).
        poll("the field, on the keyboard") {
            let gap = self.app.keyboards.firstMatch.frame.minY - self.searchField.frame.maxY
            return gap >= 0 && gap < 80
        }
    }

    internal func testResultsComeByKindAndBackKeepsThem() {
        launch("SR1")
        openSearch(typing: "lease")
        appears(text("Hugo Marchetti"), "someone this phone knows")
        appears(text("Renew the flat’s lease"), "the matter")
        appears(text("Lease renewal, second draft"), "the mail")
        app.keyboards.buttons["search"].firstMatch.tap()
        vanishes(app.keyboards.firstMatch, "the keyboard, once he searches")
        shot("results")
        let mail = app.buttons["Mail"].firstMatch
        appears(mail, "mail's own chip")
        app.buttons["Projects"].firstMatch.swipeLeft()
        mail.tap()
        appears(text("Before the lease ends"), "the fourth mail, past the three rows")
        shot("mail alone")
        let all = app.buttons["All"].firstMatch
        // Asking whether a chip past the edge can be tapped fails the flow: where it stands says it.
        for _ in 0..<6 where all.frame.minX < 0 {
            let from = app.coordinate(withNormalizedOffset: .zero)
                .withOffset(CGVector(dx: app.frame.width * 0.3, dy: all.frame.midY))
            from.press(forDuration: 0.05, thenDragTo: from.withOffset(CGVector(dx: app.frame.width * 0.5, dy: 0)))
        }
        all.tap()
        text("Renew the flat’s lease").tap()
        appears(backToSearch, "the matter's page")
        backToSearch.tap()
        vanishes(backToSearch, "the matter, closed")
        appears(text("Renew the flat’s lease"), "the same results")
        XCTAssertEqual(searchField.value as? String, "lease")
        text("The move").tap()
        appears(text("The shop opens in spring."), "the project's page")
        appears(text("Mend Gran's watch"), "its matters")
        shot("project")
    }

    /// Someone this phone knows is found once his computer says what the word is: no one is spelled "leese".
    internal func testAMisspeltWordFindsWhatHeMeant() {
        launch("SR3")
        openSearch(typing: "leese")
        appears(text("Renew the flat’s lease"), "the matter, under the word he meant")
        appears(text("Hugo Marchetti"), "someone this phone knows, under it too")
        app.keyboards.buttons["search"].firstMatch.tap()
        vanishes(app.keyboards.firstMatch, "the keyboard, once he searches")
        shot("misspelt")
    }

    internal func testWhatHeOpenedLastIsThereUntilCleared() {
        launch("SR1")
        openSearch(typing: "hugo")
        let person = element(AID.searchResult)
        appears(person, "Hugo")
        person.tap()
        appears(backToSearch, "his page")
        backToSearch.tap()
        app.buttons["Clear text"].firstMatch.tap()
        appears(text("Opened last"), "what he opened last")
        XCTAssertTrue(text("Searched last").exists)
        shot("before typing")
        app.buttons["Clear what you opened and searched last"].firstMatch.tap()
        vanishes(text("Opened last"), "his history, cleared")
    }

    /// Away from his computer the tab still opens, and says that only this phone was searched.
    internal func testOutOfReachThePhoneStillSearchesWhatItHolds() {
        launch("SR1")
        // With a list on the page: the toast that stays redrew it without end, and the keyboard never came (27 Dec 2026).
        openSearch(typing: "zebra")
        app.keyboards.buttons["search"].firstMatch.tap()
        vanishes(app.keyboards.firstMatch, "the keyboard, once he searches")
        app.buttons["Clear text"].firstMatch.tap()
        appears(text("Searched last"), "what he searched last")
        step(1)
        tap(AID.messagingTab)
        appears(element(AID.noticeOutOfReach), "his computer, out of reach", within: 60)
        openSearch(typing: "hugo")
        appears(text("Hugo Marchetti"), "someone this phone knows")
        appears(text("Only results from this iPhone."), "that only the phone was searched")
        shot("out of reach")
    }

    internal func testNothingFoundIsSaidOnceAllAnsweredThenLifeIsAsked() {
        launch("SR2")
        openSearch(typing: "zebra")
        appears(text("Nothing found"), "nothing found, said once all has answered")
        let asked = calls().filter { $0["tool"] as? String == "search_phone" && $0["query"] as? String == "zebra" }
        XCTAssertEqual(
            asked.compactMap { $0["tier"] as? String }.sorted(), ["deep", "fast", "meaning", "memory"],
            "every read asked, once")
        shot("nothing")
        tap(AID.searchAskLife)
        appears(text("Dinner is on Friday at 8."), "Life's answer, in the thread")
        poll("the ask, once") { self.calls().filter { $0["tool"] as? String == "ask_life" }.count == 1 }
    }

    internal func testChatsAreSearchedOnMessaging() {
        launch("SR2")
        openSearch(typing: "dinner")
        let row = text("Search your chats for “dinner”")
        appears(row, "the way to his chats")
        row.tap()
        let chats = app.textFields["Search chats or messages"].firstMatch
        appears(chats, "Messaging's field")
        poll("his words, carried over") { chats.value as? String == "dinner" }
    }

    /// Paired with another computer, nothing he searched on the last one is left, nor asked of the new one.
    internal func testAnotherPairingStartsSearchAfresh() throws {
        launch("SR1")
        openSearch(typing: "lease")
        appears(text("Renew the flat’s lease"), "the matter")
        app.open(try XCTUnwrap(URL(string: Self.link("b", code: "XYZ789"))))
        tap(AID.pairConfirm)
        poll("the other computer read") {
            self.calls().contains {
                $0["origin"] as? String == "b" && $0["tool"] as? String == "read_life_conversation"
            }
        }
        // The link opened Pair inside Settings: out of it, to the tabs, in the same run of the app.
        let close = app.buttons["Close"].firstMatch
        poll("the tabs again") {
            if self.tab.isHittable { return true }
            if close.exists, close.isHittable { close.tap() }
            return false
        }
        openSearch()
        XCTAssertNotEqual(searchField.value as? String, "lease", "his words for the last one")
        XCTAssertFalse(
            calls().contains { $0["origin"] as? String == "b" && $0["tool"] as? String == "search_phone" },
            "his old words, asked of the new one")
    }

    /// The screen in dark and light, kept with the results: what the visual review reads.
    private func shot(_ name: String) {
        for look in [XCUIDevice.Appearance.dark, .light] {
            XCUIDevice.shared.appearance = look
            Thread.sleep(forTimeInterval: 0.8)
            let kept = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
            kept.name = "search, \(name), \(look == .dark ? "dark" : "light")"
            kept.lifetime = .keepAlways
            add(kept)
        }
        XCUIDevice.shared.appearance = .dark
    }
}
