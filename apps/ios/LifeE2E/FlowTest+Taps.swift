import XCTest

/// Taps that wait for the screen to hold still first.
extension FlowTest {
    /// Waits until `element` holds still (the same frame twice in a row): a tap aimed while the screen still moves lands
    /// on what is there by then.
    internal func comesToRest(_ element: XCUIElement) {
        var last: CGRect = .null
        poll("\(element) at rest") {
            let frame: CGRect = element.exists ? element.frame : .null
            defer { last = frame }
            return !frame.isEmpty && !frame.isInfinite && frame == last
        }
    }

    /// Drags the page up until `element` stands between the header and the floating tabs. Each drag holds before it lets
    /// go, so nothing glides. XCUITest only brings a row to the screen's edge, where a tap on it lands on a tab.
    internal func clearOfTheTabs(_ element: XCUIElement) {
        let height: CGFloat = app.frame.height
        let isClear: () -> Bool = { element.frame.minY > height * 0.15 && element.frame.maxY < height * 0.9 }
        for _ in 0..<12 where !isClear() {
            app.coordinate(withNormalizedOffset: CGVector(dx: 0.98, dy: 0.7)).press(
                forDuration: 0.05, thenDragTo: app.coordinate(withNormalizedOffset: CGVector(dx: 0.98, dy: 0.35)),
                withVelocity: .fast, thenHoldForDuration: 0.2)
        }
        comesToRest(element)
        XCTAssertTrue(isClear(), "\(element) between the header and the tabs")
    }

    /// The composer's microphone: iOS's own key under the keyboard carries the same label.
    internal var dictate: XCUIElement {
        app.buttons.matching(NSPredicate(format: "label == 'Dictate' AND identifier != 'dictation'")).firstMatch
    }

    /// The keyboard put away by a finger drawn down the right margin past its top, where no row takes the touch.
    internal func dragTheKeyboardAway() {
        app.coordinate(withNormalizedOffset: CGVector(dx: 0.98, dy: 0.3)).press(
            forDuration: 0.1, thenDragTo: app.coordinate(withNormalizedOffset: CGVector(dx: 0.98, dy: 0.97)))
    }

    /// The software keyboard, up on the screen: with a hardware keyboard it exists too, under the screen's edge.
    internal func keyboardComesUp(_ what: String) {
        let keyboard: XCUIElement = app.keyboards.firstMatch
        appears(keyboard, what)
        poll("\(what), on the screen") { keyboard.frame.maxY <= app.frame.maxY + 1 }
        comesToRest(keyboard)
    }

    internal func tapAtRest(_ element: XCUIElement) {
        comesToRest(element)
        element.tap()
    }

    /// A link in a SwiftUI text has no activation point XCTest trusts; its frame's middle is on its words (one line).
    internal func tapMiddle(of link: XCUIElement) {
        comesToRest(link)
        let half: Double = 0.5
        link.coordinate(withNormalizedOffset: CGVector(dx: half, dy: half)).tap()
    }
}
