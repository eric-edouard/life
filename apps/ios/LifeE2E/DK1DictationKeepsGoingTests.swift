import XCTest

/// DK1: a dictation begun in Life's chat goes on while he uses the rest of the app, and its words land in Life's chat.
@MainActor final class DK1DictationKeepsGoingTests: FlowTest {
    deinit { /* FlowTest tears down the app. */  }

    private static let words = "Tell Ana the cake is ready"
    private var stop: XCUIElement { app.buttons["Stop dictating"].firstMatch }

    private func dictating(_ scenario: String, after draft: String? = nil) {
        app.launchEnvironment["E2E_COMPOSER_WORDS"] = Self.words
        launch(scenario)
        appears(field, "composer")
        if let draft {
            tapAtRest(field)
            keyboardComesUp("Life keyboard")
            write(draft)
            dragTheKeyboardAway()
        }
        tapAtRest(dictate)
        appears(stop, "stop key")
    }

    private func stopsAndLands(after draft: String? = nil) {
        appears(stop, "still recording in Life's chat")
        XCTAssertFalse(app.buttons["Try again"].exists, "nothing failed")
        tapAtRest(stop)
        poll("the words land in Life's chat") { self.field.value as? String == [draft, Self.words].compactMap(\.self).joined(separator: " ") }
    }

    internal func testItGoesOnOverTheOtherTabs() {
        dictating("U1")
        tap(AID.messagingTab)
        vanishes(stop, "Life's field behind Messaging")
        tap(AID.searchTab)
        tap(AID.lifeTab)
        stopsAndLands()
    }

    internal func testItGoesOnUnderAPageWithItsOwnField() {
        dictating("U1", after: "For Ana:")
        app.buttons.containing(NSPredicate(format: "label CONTAINS %@", "Calling the repair shop")).firstMatch.tap()
        appears(text("Mend Gran's watch"), "its matter's page")
        vanishes(stop, "the page's own field is at rest")
        goBack("the matter's page")
        stopsAndLands(after: "For Ana:")
    }

    /// A second dictation takes the microphone: the first one's words are written and wait in Life's chat.
    internal func testAnotherDictationLeavesTheFirstOnesWordsInLifesChat() {
        dictating("U1")
        tap(AID.searchTab)
        tapAtRest(dictate)
        appears(stop, "the search is heard")
        tapAtRest(stop)
        tap(AID.lifeTab)
        poll("the first words wait in Life's chat") { self.field.value as? String == Self.words }
        XCTAssertFalse(app.buttons["Try again"].exists, "nothing failed")
    }
}
