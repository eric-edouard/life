import XCTest

@MainActor final class LD1LandedDictationTests: FlowTest {
    deinit { /* FlowTest tears down the app. */  }

    /// A long dictation, then another after it, on a film to look at: each ends on its last words, and the first stays put
    /// while the second comes in.
    internal func testLongDictationsEndOnTheirLastWords() {
        film(Self.long, rounds: 2)
    }

    /// Short ones, one after another: the words already there stay as they are.
    internal func testShortDictationsLeaveTheWordsBeforeThem() {
        film("Tell her the table is booked for eight, and that we are bringing the cake.", rounds: 3)
    }

    internal func testLongSearchDictationKeepsTheKeyboardClosed() {
        app.launchEnvironment["E2E_COMPOSER_WORDS"] = Self.long
        launch("SR1", extraArguments: ["-e2eKeepAnimations", "YES"])
        tap(AID.searchTab)
        let search = app.textFields["Search your life"].firstMatch
        appears(search, "search field")
        XCTAssertFalse(app.keyboards.firstMatch.exists)
        land("search", in: search, by: dictate, is: Self.long)
        XCTAssertFalse(app.keyboards.firstMatch.exists)
    }

    /// The same in a Settings field, which grows with its words on a page that scrolls.
    internal func testASettingsFieldKeepsItsWordsAndEndsOnTheNewOnes() {
        let pastThePage = Self.long + " " + Self.long
        app.launchEnvironment["E2E_COMPOSER_WORDS"] = pastThePage
        launch("SE3", open: "life://open?screen=settings", extraArguments: ["-e2eKeepAnimations", "YES"])
        tap(AID.settingsArea("automation"))
        tap(AID.settingsWords("ins_000000000022"))
        let words = app.descendants(matching: .any).matching(
            NSPredicate(format: "label == %@ AND value CONTAINS %@", "Life follows this", "Keep answers brief")
        ).firstMatch
        appears(words, "the instruction as it stands")
        let before = words.value as? String ?? ""
        // The page behind the sheet has its own field and microphone.
        let key = app.buttons.matching(NSPredicate(format: "label == 'Dictate' AND identifier == ''")).firstMatch
        land("settings", in: words, by: key, is: before + " " + pastThePage)
        poll("the end of the words, above Save") {
            key.frame.maxY <= self.app.buttons[AID.wordsSave].frame.minY
                && self.app.staticTexts["Life follows this"].frame.minY < 0
        }
    }

    private static let long = (1...30).map { "Sentence \($0) goes on a little." }.joined(separator: " ")

    private func film(_ final: String, rounds: Int) {
        app.launchEnvironment["E2E_COMPOSER_WORDS"] = final
        launch("Steer", extraArguments: ["-e2eKeepAnimations", "YES"])
        appears(field, "composer")
        for round in 1...rounds {
            land("\(round)", in: field, by: dictate, is: Array(repeating: final, count: round).joined(separator: " "))
        }
    }

    private func land(_ name: String, in field: XCUIElement, by key: XCUIElement, is whole: String) {
        tapAtRest(key)
        let stop = app.buttons["Stop dictating"]
        appears(stop, "stop key")
        Thread.sleep(forTimeInterval: 0.6)
        tapAtRest(stop)
        poll("\(name) lands") { field.value as? String == whole }
        for frame in 0..<6 {
            let shot = XCTAttachment(screenshot: app.screenshot())
            (shot.name, shot.lifetime) = ("landed-\(name)-\(frame)", .keepAlways)
            add(shot)
        }
    }
}
