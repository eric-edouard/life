import QuartzCore
import XCTest

/// SB1, regression case `sent-bubble-rises-from-the-field`: what he sends to Life used to be at the top in one frame, his
/// bubble fading in where it ended. It leaves the field and travels, on the first send after opening, on the next, and
/// after he scrolled up and back.
@MainActor internal final class SB1SentBubbleRisesTests: FlowTest {
    internal func testItTravelsFromTheField() throws {
        launch("AnswerRoom")
        appears(field, "the thread")
        try rises("Quick check on Tuesday?")
        try rises("And what about Friday?")
        app.swipeDown(velocity: .fast)
        Thread.sleep(forTimeInterval: 1)
        for _ in 0..<3 { app.swipeUp(velocity: .fast) }
        Thread.sleep(forTimeInterval: 1)
        try rises("Thanks, and Saturday?")
    }

    private func rises(_ words: String) throws {
        field.tap()
        appears(app.keyboards.firstMatch, "the keyboard")
        field.typeText(words)
        let sent = CACurrentMediaTime()
        app.buttons["Send"].tap()
        Thread.sleep(forTimeInterval: 2.5)
        // Its top and how opaque, on each frame it was drawn in sight.
        let drawn = try drawnFrames().filter { $0.t > sent }.compactMap { $0.m["his words: \(words)"]?.first }
            .filter { $0[4] > 0.5 }.map { $0[1] }
        let (start, end) = (try XCTUnwrap(drawn.first, "never drawn"), try XCTUnwrap(drawn.last))
        let path = drawn.map { String(Int($0)) }.joined(separator: " ")
        XCTAssertGreaterThan(start - end, 250, "\(words) did not come from the field: \(path)")
        let leap = zip(drawn, drawn.dropFirst()).map { abs($0 - $1) }.max() ?? 0
        XCTAssertLessThan(leap, (start - end) / 2, "\(words) jumped: \(path)")
    }
}
