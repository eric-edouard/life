import XCTest

/// MS13: Settings → Messaging's "Keep out of my list": he opens the default filter, reads why each chat is out, keeps one
/// in his list, turns the filter off and on, adds one in his own words, then removes it.
@MainActor internal final class MS13ChatFiltersTests: FlowTest {
    internal func testHisChatFilters() {
        launch("MS13", open: "life://open?screen=settings")
        tap(AID.settingsArea("phone"))
        tap(AID.settingsMore("phone"))
        tap(AID.settingsSection("messaging"))
        let ads = element(AID.chatFilter("cf_ads"))
        appears(ads, "the default filter")
        XCTAssertTrue(ads.label.contains("3 chats"), "how many chats it keeps out: \(ads.label)")
        tap(AID.chatFilter("cf_ads"))

        appears(text("A shop sending weekly offers"), "why a chat is out")
        tapAtRest(app.buttons["Keep Bloom Garden Store in my list"])
        vanishes(text("A shop sending weekly offers"), "the kept chat's row")
        XCTAssertEqual(kept(), 1)

        let toggle = element(AID.chatFilterOn).switches.firstMatch
        tapAtRest(toggle)
        appears(text("Off. It keeps nothing out of your list."), "the filter off")
        tapAtRest(toggle)
        appears(text("An unknown number advertising a discount"), "what it catches, back on")
        app.buttons["BackButton"].firstMatch.tap()

        tap(AID.chatFilter(nil))
        let words = text("What to keep out of my list")
        appears(words, "the new filter's field")
        words.tap()
        app.typeText("Football groups")
        tap(AID.chatFilterSave)
        let football = app.descendants(matching: .any).matching(
            NSPredicate(
                format: "identifier BEGINSWITH 'settings.messaging.filter.' AND label CONTAINS 'Football groups'")
        ).firstMatch
        appears(football, "his own filter, listed")
        football.tap()
        tap(AID.chatFilterRemove)
        tapAtRest(element("confirm.act"))
        vanishes(football, "the removed filter")
        appears(element(AID.chatFilter("cf_ads")), "the list of filters")
    }

    /// The chat state changes Life kept.
    private func kept() -> Int {
        calls().filter { $0["tool"] as? String == "change_local_chat_state" && $0["outcome"] as? String == "kept" }
            .count
    }

    deinit { _ = () }
}
