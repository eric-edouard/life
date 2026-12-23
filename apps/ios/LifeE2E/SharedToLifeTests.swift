import XCTest

/// What he shared from another app waits in the app group (`-e2eShare`: a picture, a text file and a link): the main
/// chat's composer takes it, and nothing is sent.
@MainActor final class SharedToLifeTests: FlowTest {
    private var picture: XCUIElement { app.buttons["Remove Beach.jpg"] }

    func testAShareLandsInTheComposerUnsent() {
        launch("Steer", open: "life://open?screen=share", extraArguments: ["-e2eShare", "now"])
        appears(picture, "the shared picture in the composer")
        appears(app.buttons["Remove notes.txt"], "the shared file beside it")
        poll("the shared link is the field's words") { self.field.value as? String == "https://a.test/trip" }
        XCTAssertFalse(calls().contains { $0["tool"] as? String == "ask_life" })
    }

    /// Back in the app on a card, the share brings the main chat forward; a draft he is editing keeps its page and his
    /// words, even while he looks at another tab.
    func testAShareWaitsForTheDraftHeIsEditing() {
        launch("C3", extraArguments: ["-e2eShare", "away"])
        openTheAsk()
        tapAtRest(app.buttons["Edit the words"])
        let words = element(AID.askHandEdit(Self.ask))
        appears(words, "the draft's words in the field")
        appears(app.keyboards.firstMatch, "the keyboard")
        app.typeText(" Thanks!")
        leaveAndComeBack()
        appears(text("What you shared waits"), "why the share is not there yet")
        XCTAssertFalse(picture.exists)
        // The field gives up the keyboard, which hides the tabs.
        app.staticTexts["Editing the draft"].swipeDown()
        tap(AID.messagingTab)
        vanishes(text("What you shared waits"), "the first notice")
        leaveAndComeBack()
        appears(text("What you shared waits"), "the notice again, over another tab")
        tap(AID.lifeTab)
        appears(words, "the draft he is still editing")
        XCTAssertTrue((words.value as? String ?? "").contains("Thanks!"))
        tapAtRest(app.buttons["Cancel edit"])
        vanishes(words, "the edit, cancelled")
        leaveAndComeBack()
        appears(picture, "the main chat, with the shared picture")
    }

    private func leaveAndComeBack() {
        let other = XCUIApplication(bundleIdentifier: "com.apple.Preferences")
        other.activate()
        XCTAssertTrue(other.wait(for: .runningForeground, timeout: 20))
        app.activate()
        XCTAssertTrue(app.wait(for: .runningForeground, timeout: 20))
    }
}
