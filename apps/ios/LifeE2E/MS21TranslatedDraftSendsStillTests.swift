import XCTest

/// MS21, regression case `draft-send-moves-nothing`: a translated three-bubble draft, sent after an hour of quiet. The
/// button row used to fold away at his tap, a date line opened over the draft, and both threw the bubbles around before
/// any was sent. Measured from before his tap, with animations on, until the last message lands: nothing moves, and each
/// bubble keeps its translation. Then "Sent" takes the row's place, and still nothing moves.
@MainActor internal final class MS21TranslatedDraftSendsStillTests: FlowTest {
    private static let above = "Dinner at 8 tonight?"
    private static let bubbles = [
        "Perfecto, nos vemos allí a las ocho", "Yo llevo el vino y algo de postre para todos",
        "Guárdame un sitio, por favor",
    ]
    private static let translations = [
        "Perfect, see you there at eight", "I'll bring the wine and some dessert for everyone",
        "Save me a seat, please",
    ]

    private func saying(containing words: String) -> XCUIElement {
        app.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS %@", words)).firstMatch
    }

    /// Where the message above the set, its last bubble and, while it is there, its Send stand.
    private func places(withSend: Bool = true) -> [CGFloat] {
        [app.staticTexts[Self.above].firstMatch.frame.minY, saying(containing: Self.bubbles[2]).frame.minY]
            + (withSend ? [element(AID.askAnswer("dec_000000000001", "send")).frame.midY] : [])
    }

    /// Watches `seconds` of it: nothing left its place.
    private func stands(_ before: [CGFloat], _ when: String, for seconds: Double = 1.2) {
        let end = Date.now.addingTimeInterval(seconds)
        var worst: [CGFloat] = before.map { _ in 0 }
        repeat {
            worst = zip(worst, zip(before, places(withSend: before.count > 2))).map { max($0, abs($1.0 - $1.1)) }
        } while Date.now < end
        for (name, moved) in zip(["the message above", "the last bubble", "Send"], worst) {
            XCTAssertLessThanOrEqual(moved, 1, "\(name) moved, \(when)")
        }
        let shot = XCTAttachment(screenshot: app.screenshot())
        (shot.name, shot.lifetime) = (when, .keepAlways)
        add(shot)
    }

    internal func testNothingMovesFromHisTapToTheLastMessage() {
        launch("MS21", clock: "2026-12-09T12:00:00Z")
        tap(AID.messagingTab)
        tap(AID.chatRow)
        let send: XCUIElement = element(AID.askAnswer("dec_000000000001", "send"))
        poll("the draft's Send") { send.exists && send.isHittable }
        for words in Self.translations { appears(saying(containing: words), "its translation, drafted") }
        Thread.sleep(forTimeInterval: 1)
        let before = places()
        send.tap()
        stands(before, "his tap")
        step(1)
        stands(before, "Life's read without the draft")
        for landed in 1...2 {
            appears(app.descendants(matching: .any)["Sent: \(Self.bubbles[landed - 1])"], "bubble \(landed) sent")
            stands(before, "bubble \(landed) solid")
            step(landed + 1)
            poll("message \(landed) stands for it") {
                !self.app.descendants(matching: .any)["Sent: \(Self.bubbles[landed - 1])"].exists
            }
            stands(before, "\(landed) landed")
            appears(saying(containing: Self.translations[landed - 1]), "its translation, landed")
        }
        appears(app.descendants(matching: .any)["Sent: \(Self.bubbles[2])"], "its last bubble sent")
        step(4)
        poll("message 3 stands for it") {
            !self.app.descendants(matching: .any)["Sent: \(Self.bubbles[2])"].exists
        }
        appears(app.staticTexts["Sent"].firstMatch, "one status, under the last")
        stands(Array(before.prefix(2)), "Sent, in the row's place")
        for words in Self.translations { appears(saying(containing: words), "its translation, sent") }
        XCTAssertEqual(sends().count, 1, "one answer, sent once")
    }

    deinit { _ = () }
}
