import XCTest

/// MS19: a draft asked for in a chat always comes back with something: when nothing obvious waits to be written, the
/// bubble he watched Life work in suggests what it could be about, "Something else" opens the composer for his own
/// words, and what he picks is written in that bubble. Made-up people only; every chat read is the server's.
@MainActor internal final class MS19DraftSuggestionsOnChatTests: FlowTest {
    private static let card = "dec_000000000001"
    private static let picked = "Settle the concert tickets"

    private func asks() -> [String] {
        calls().filter { $0["tool"] as? String == "ask_life" }.compactMap { $0["words"] as? String }
    }

    internal func testADraftWithNothingObviousSuggestsWhatToWrite() {
        launch("MS19")
        tap(AID.messagingTab)
        appears(element(AID.chatRow), "the chat list")
        app.descendants(matching: .any).matching(identifier: AID.chatRow).firstMatch.tap()
        appears(element(AID.chatPage), "the chat page")
        let sparkle: XCUIElement = app.buttons["Draft a reply"]
        appears(sparkle, "the composer's sparkle")
        sparkle.tap()
        appears(app.buttons["Stop"], "Stop, under the bubble Life works in")
        shot("Life works on the draft")

        appears(text("What should it be about?"), "the bubble, asking what to write")
        let suggestion: XCUIElement = app.buttons.matching(
            NSPredicate(format: "label BEGINSWITH %@", Self.picked)
        ).firstMatch
        appears(suggestion, "a suggestion drawn from their chat")
        Thread.sleep(forTimeInterval: 1)
        let other: XCUIElement = app.buttons["Something else"]
        let composer: XCUIElement = app.textFields.matching(identifier: AID.chatComposer).firstMatch
        XCTAssertLessThanOrEqual(other.frame.maxY, composer.frame.minY, "its keys stand clear of the composer")
        shot("the suggestions")

        other.tap()
        appears(text("Life writes the draft"), "the composer, for his own words")
        shot("his own words")
        app.buttons["Back to the suggestions"].tap()
        vanishes(text("Life writes the draft"), "the composer, his message's again")

        suggestion.tap()
        poll("his pick, asked of Life") { self.asks().last?.contains(Self.picked) == true }
        vanishes(text("What should it be about?"), "the suggestions, once he picked")
        step(1)
        appears(element(AID.askAnswer(Self.card, "send")), "the draft he picked, with Send")
        shot("the draft")
    }

    private func shot(_ name: String) {
        let shot = XCTAttachment(screenshot: app.screenshot())
        (shot.name, shot.lifetime) = (name, .keepAlways)
        add(shot)
    }

    deinit { _ = () }
}
