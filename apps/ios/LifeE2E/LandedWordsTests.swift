@testable import LifeUI
import SwiftUI
import UIKit
import XCTest

/// Dictated words landing in a real SwiftUI field: only they fade in, and the field ends on them.
@MainActor internal final class LandedWordsTests: XCTestCase {
    @Observable final class Draft {
        var text = ""
        var landed: LandedWords?
    }

    private struct Field: View {
        @Bindable var draft: Draft
        var horizontal = false
        var body: some View {
            TextField("", text: $draft.text, axis: horizontal ? .horizontal : .vertical).lineLimit(1...8)
                .shows(landed: draft.landed, in: draft.text, lines: 8)
                .frame(width: 320)
        }
    }

    private static let long = (1...60).map { "Sentence \($0) goes on a little." }.joined(separator: " ")

    private func find<T: UIView>(_ type: T.Type, in view: UIView) -> T? {
        (view as? T) ?? view.subviews.lazy.compactMap { self.find(type, in: $0) }.first
    }

    private func show(_ text: String) async throws -> (draft: Draft, field: UITextView, window: UIWindow) {
        try await show(text, as: UITextView.self)
    }

    private func show<T: UIView>(_ text: String, as type: T.Type) async throws -> (Draft, T, UIWindow) {
        let draft = Draft()
        draft.text = text
        let scene = try XCTUnwrap(UIApplication.shared.connectedScenes.first as? UIWindowScene)
        let window = UIWindow(windowScene: scene)
        window.rootViewController = UIHostingController(
            rootView: Field(draft: draft, horizontal: type == UITextField.self))
        window.makeKeyAndVisible()
        try await settle(window, for: 0.2)
        return (draft, try XCTUnwrap(find(type, in: window)), window)
    }

    private func land(_ words: String, in draft: Draft) {
        draft.text = draft.text.isEmpty ? words : draft.text + " " + words
        draft.landed = LandedWords(words, endingAt: draft.text.endIndex, in: draft.text)
    }

    /// The runner's own window is laid out by hand: with no app in front, nothing else asks it to.
    private func settle(_ window: UIWindow, for seconds: Double) async throws {
        for _ in 0..<Int(seconds / 0.016) {
            window.rootViewController?.view.setNeedsLayout()
            window.layoutIfNeeded()
            try await Task.sleep(for: .milliseconds(16))
        }
    }

    private func rest(_ window: UIWindow) async throws { try await settle(window, for: RevealInk.duration + 0.8) }

    /// Whether the word at `offset` shows whole, or is still coming in.
    private func isSteady(_ offset: Int, in field: UITextView) throws -> Bool {
        let mask = try XCTUnwrap(field.layer.mask, "the new words are coming in")
        let steady = try XCTUnwrap(mask.sublayers?.compactMap { $0 as? CAShapeLayer }.first?.path)
        let place = try XCTUnwrap(field.position(from: field.beginningOfDocument, offset: offset))
        let caret = field.caretRect(for: place)
        return steady.contains(CGPoint(x: caret.midX + 3, y: caret.midY), using: .evenOdd)
    }

    internal func testOneLineFadesOnlyTheDictatedWords() async throws {
        let (draft, field, window) = try await show("Old", as: UITextField.self)
        defer { window.isHidden = true }
        land("new words", in: draft)
        try await settle(window, for: 0.06)
        let ink = try XCTUnwrap(field.layer.mask?.sublayers?.compactMap { $0 as? CAGradientLayer }.first)
        XCTAssertGreaterThan(ink.frame.minX, 10)
        XCTAssertGreaterThan(ink.frame.width, 30)
        try await rest(window)
        XCTAssertNil(field.layer.mask)
        XCTAssertFalse(field.isFirstResponder)
    }

    internal func testOneLineKeepsTheEndInSightUntilEditing() async throws {
        let (draft, field, window) = try await show("", as: UITextField.self)
        defer { window.isHidden = true }
        land(Self.long, in: draft)
        try await settle(window, for: 0.06)
        let probe = try XCTUnwrap(find(LandedWordsProbe.self, in: window))
        let line = try XCTUnwrap(find(UITextView.self, in: probe))
        XCTAssertNotNil(line.layer.mask)
        try await rest(window)
        XCTAssertNil(line.layer.mask)
        XCTAssertLessThan(line.frame.minX, -100)
        let end = probe.convert(line.caretRect(for: line.endOfDocument), from: line)
        XCTAssertTrue(probe.bounds.intersects(end), "last word at \(end) within \(probe.bounds)")
        XCTAssertFalse(field.isFirstResponder)
        XCTAssertEqual(field.text, Self.long)
        field.sendActions(for: .editingDidBegin)
        XCTAssertNil(line.superview)
        XCTAssertNil(field.layer.mask)
    }

    internal func testTallFieldWithAHeightCapScrollsWithoutAPage() async throws {
        let (draft, field, window) = try await show("")
        defer { window.isHidden = true }
        draft.text = Self.long
        try await settle(window, for: 0.2)
        field.contentOffset = .zero
        let probe = try XCTUnwrap(find(LandedWordsProbe.self, in: window))
        let words = LandedWords(Self.long, endingAt: Self.long.endIndex, in: Self.long)
        probe.take(words, in: Self.long, lines: .max, moves: false)
        probe.layoutIfNeeded()
        XCTAssertGreaterThan(field.contentOffset.y, 100)
        XCTAssertEqual(field.contentOffset.y, field.contentSize.height - field.bounds.height, accuracy: 3)
        XCTAssertNil(field.layer.mask)
        probe.end()
    }

    internal func testALongDictationEndsOnItsLastWords() async throws {
        let (draft, field, window) = try await show("")
        defer { window.isHidden = true }
        land(Self.long, in: draft)
        try await settle(window, for: 0.06)
        XCTAssertFalse(try isSteady(Self.long.count - 3, in: field), "the last line waits its turn")
        XCTAssertTrue(try isSteady(0, in: field), "no time goes to words out of sight")
        XCTAssertGreaterThan(field.contentOffset.y, 200, "at the end from the start, never through the words before")
        try await rest(window)
        XCTAssertGreaterThan(field.contentSize.height, field.bounds.height + 40, "more words than the field shows")
        XCTAssertEqual(field.contentOffset.y, field.contentSize.height - field.bounds.height, accuracy: 3)
        XCTAssertNil(field.layer.mask)
        XCTAssertFalse(field.isFirstResponder, "the keyboard stays as it was")
    }

    internal func testWordsAfterOthersFadeInAlone() async throws {
        let before = "The words he had already written stay exactly where they are."
        let (draft, field, window) = try await show(before)
        defer { window.isHidden = true }
        land("And these come after them.", in: draft)
        try await settle(window, for: 0.06)
        XCTAssertTrue(try isSteady(0, in: field))
        XCTAssertTrue(try isSteady(before.count - 2, in: field))
        XCTAssertFalse(try isSteady(before.count + 2, in: field))
        XCTAssertEqual(field.contentOffset.y, 0, accuracy: 1, "a text that fits never moves")
        try await rest(window)
        XCTAssertNil(field.layer.mask)
        XCTAssertEqual(field.contentOffset.y, 0, accuracy: 1)
    }

    internal func testWritingOverThemLeavesNoMask() async throws {
        let (draft, field, window) = try await show("")
        defer { window.isHidden = true }
        land("Heard words", in: draft)
        try await settle(window, for: 0.06)
        draft.text = ""
        try await rest(window)
        XCTAssertNil(field.layer.mask)
    }

    internal func testWordsHeWritesMidFadeShowAtOnce() async throws {
        let (draft, field, window) = try await show("")
        defer { window.isHidden = true }
        land("Heard words", in: draft)
        try await settle(window, for: 0.06)
        XCTAssertNotNil(field.layer.mask)
        // As tall as before, so the field asks for no layout.
        draft.text = "Other words"
        try await Task.sleep(for: .milliseconds(50))
        XCTAssertNil(field.layer.mask)
    }

    internal func testALongRightToLeftDictationFadesInOnlyTheLinesThatShow() async throws {
        let (draft, field, window) = try await show("")
        defer { window.isHidden = true }
        let long = Array(repeating: "\u{5DE}\u{5D9}\u{5DC}\u{5D9}\u{5DD} \u{5E9}\u{5DC}\u{5D5}\u{5DD}", count: 90)
            .joined(separator: " ")
        land(long, in: draft)
        try await settle(window, for: 0.06)
        XCTAssertNotNil(field.layer.mask)
        let first = try XCTUnwrap(
            field.closestPosition(to: CGPoint(x: field.bounds.width, y: field.contentOffset.y + 4)))
        XCTAssertGreaterThan(field.contentOffset.y, 100)
        XCTAssertFalse(
            try isSteady(field.offset(from: field.beginningOfDocument, to: first) + 2, in: field),
            "the first line that shows comes in whole")
        try await rest(window)
        XCTAssertNil(field.layer.mask)
    }
}
