@testable import LifeUI
import UIKit
import XCTest

/// Words of a live conversation as they land: the ones already there stay, the end stays in sight.
@MainActor internal final class LiveVoiceWordsTests: XCTestCase {
    deinit { /* Nothing to undo. */  }

    private let font = UIFont.systemFont(ofSize: 17)
    private let sentence = "We leave early on Friday and stop for lunch by the lake. "

    private func words(_ text: String, _ ink: UIColor = .white) -> NSAttributedString {
        NSAttributedString(string: text, attributes: [.font: font, .foregroundColor: ink])
    }

    internal func testKeepsWhatStandsAndOnlyThat() {
        let before = words("We leave early on Friday")
        XCTAssertEqual(LiveVoiceWordsView.kept(of: before, in: words("We leave early on Friday and stop")), 24)
        XCTAssertEqual(LiveVoiceWordsView.kept(of: before, in: words("We leave early on Fri, right?")), 21)
        XCTAssertEqual(LiveVoiceWordsView.kept(of: before, in: words("We could also stay home.")), 0)
        XCTAssertEqual(LiveVoiceWordsView.kept(of: before, in: words("We leave early on Friday", .blue)), 0)
        XCTAssertEqual(LiveVoiceWordsView.kept(of: words(""), in: before), 0)
    }

    internal func testAnyChunkRestsOnItsEndAndSaysItsHeight() async throws {
        let view = LiveVoiceWordsView(frame: CGRect(x: 0, y: 0, width: 320, height: 98))
        view.maxHeight = 98
        var needed: [CGFloat] = []
        view.needs = { needed.append($0) }
        for text in ["Listening", sentence, String(repeating: sentence, count: 22), sentence] {
            view.take(text, ink: .white, font: font, isOpen: true)
            view.layoutIfNeeded()
            XCTAssertEqual(view.text.text, text)
            XCTAssertEqual(view.text.center.y + view.text.bounds.height / 2, 98, accuracy: 0.5)
            XCTAssertTrue(view.text.transform.isIdentity)
        }
        try await Task.sleep(for: .milliseconds(50))
        XCTAssertEqual(needed.count, 4)
        XCTAssertGreaterThan(needed[2], 98 * 4)
        XCTAssertEqual(needed[1], needed[3])
        view.stop()
    }
}
