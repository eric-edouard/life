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

    /// Back in the app on a card, the share brings the main chat forward; a draft he is editing keeps its page.
    func testAShareWaitsForTheDraftHeIsEditing() {
        launch("C1", extraArguments: ["-e2eShare", "away"])
        appears(field, "the thread")
        step(1)
        tap(AID.inboxTab)
        tap(AID.askRow(Self.ask))
        tapAtRest(app.buttons["Edit"])
        let words = element(AID.askHandEdit(Self.ask))
        appears(words, "the draft's words in the field")
        leaveAndComeBack()
        appears(words, "the draft he is still editing")
        XCTAssertFalse(picture.exists)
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
    }
}
