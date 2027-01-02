import XCTest

/// DK1: a dictation begun in Life's chat goes on while he uses the rest of the app, and its words land in Life's chat.
@MainActor final class DK1DictationKeepsGoingTests: FlowTest {
    deinit { /* FlowTest tears down the app. */  }

    private static let words = "Tell Ana the cake is ready"
    private var stop: XCUIElement { app.buttons["Stop dictating"].firstMatch }

    private var bar: XCUIElement { app.buttons[AID.dictationBar].firstMatch }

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
        poll("the words land in Life's chat") {
            self.field.value as? String == [draft, Self.words].compactMap(\.self).joined(separator: " ")
        }
    }

    internal func testItGoesOnOverTheOtherTabs() {
        dictating("DK1")
        XCTAssertFalse(bar.exists, "Life's own field says it")
        tap(AID.messagingTab)
        appears(bar, "the bar over Messaging")
        poll("his last words") { self.bar.value as? String == Self.words }
        tap(AID.searchTab)
        appears(bar, "the bar over Search")
        tapAtRest(bar)
        vanishes(bar, "the bar, back in Life's chat")
        stopsAndLands()
    }

    internal func testStoppedFromAChatItsWordsWaitInLifesChat() {
        dictating("DK1")
        tap(AID.messagingTab)
        tapAtRest(element(AID.chatRow))
        let composer = app.textFields.matching(identifier: AID.chatComposer).firstMatch
        appears(composer, "the chat's composer")
        poll("the bar stands over the composer") { self.bar.exists && self.bar.frame.maxY <= composer.frame.minY }
        comesToRest(bar)
        tapAtRest(stop)
        appears(text("In Life’s chat"), "where the words went")
        tapAtRest(app.buttons["Open"].firstMatch)
        poll("the words wait in Life's chat") { self.field.value as? String == Self.words }
        vanishes(text("In Life’s chat"), "the bar")
    }

    /// On the Mac the bar once stood on this composer. There the chat stands beside the list, which no flow here shows.
    internal func testTheBarStandsOverAChatLeftOpen() {
        app.launchEnvironment["E2E_COMPOSER_WORDS"] = Self.words
        launch("DK1")
        tap(AID.messagingTab)
        tapAtRest(element(AID.chatRow))
        let composer = app.textFields.matching(identifier: AID.chatComposer).firstMatch
        appears(composer, "the chat's composer")
        for _ in 1...2 {
            tap(AID.lifeTab)
            tapAtRest(dictate)
            appears(stop, "stop key")
            tap(AID.messagingTab)
            appears(bar, "the bar")
            comesToRest(bar)
            XCTAssertLessThanOrEqual(bar.frame.maxY, composer.frame.minY, "over the composer")
            tapAtRest(stop)
            vanishes(text("In Life’s chat"), "the bar")
        }
    }

    internal func testSentFromAnotherPageWithoutLeavingIt() {
        dictating("DK1")
        tap(AID.messagingTab)
        appears(bar, "the bar")
        tapAtRest(app.buttons["Send"].firstMatch)
        appears(text("Sent to Life"), "it went")
        vanishes(text("Sent to Life"), "gone by itself")
        XCTAssertTrue(element(AID.chatRow).exists, "still on Messaging")
        tap(AID.lifeTab)
        appears(text(Self.words), "his words in Life's chat")
        XCTAssertNotEqual(field.value as? String, Self.words, "nothing left in the field")
    }

    internal func testItGoesOnUnderAPageWithItsOwnField() {
        dictating("DK1", after: "For Ana:")
        app.buttons.containing(NSPredicate(format: "label CONTAINS %@", "Calling the repair shop")).firstMatch.tap()
        appears(text("Mend Gran's watch"), "its matter's page")
        appears(bar, "the bar over the page's own field")
        goBack("the matter's page")
        stopsAndLands(after: "For Ana:")
    }

    /// Out of the app the recording goes on, and the Dynamic Island runs its time. A tap on it comes back to Life's chat.
    internal func testItGoesOnWithTheAppAway() {
        dictating("DK1")
        tap(AID.messagingTab)
        appears(bar, "the bar over Messaging")
        XCUIDevice.shared.press(.home)
        XCTAssertTrue(app.wait(for: .runningBackground, timeout: 10), "in the background")
        let home = XCUIApplication(bundleIdentifier: "com.apple.springboard")
        let time = home.staticTexts.matching(NSPredicate(format: "label MATCHES %@", "0:[0-9]{2}")).firstMatch
        XCTAssertTrue(time.waitForExistence(timeout: 10), "its time in the Dynamic Island")
        time.tap()
        XCTAssertTrue(app.wait(for: .runningForeground, timeout: 10), "back in the app")
        vanishes(bar, "the bar, back in Life's chat")
        stopsAndLands()
    }

    /// A second dictation takes the microphone: the first one's words are written and wait in Life's chat.
    internal func testAnotherDictationLeavesTheFirstOnesWordsInLifesChat() {
        dictating("DK1")
        tap(AID.searchTab)
        tapAtRest(dictate)
        appears(stop, "the search is heard")
        tapAtRest(stop)
        tap(AID.lifeTab)
        poll("the first words wait in Life's chat") { self.field.value as? String == Self.words }
        XCTAssertFalse(app.buttons["Try again"].exists, "nothing failed")
    }
}
