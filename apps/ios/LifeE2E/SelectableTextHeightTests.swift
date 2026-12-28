@testable import LifeUI
import UIKit
import XCTest

/// Verifies `SelectableText.measureHeight(of:width:in:assigned:)` against the production `SelectableText.makeTextView()`
/// path: both height bounds (`drawn <= measured <= drawn + 1`), probe-width safety, selection survival across resize,
/// cache-hit width sync (`A -> B -> A -> B`), and O(1) cached scroll lookup cost.
@MainActor internal final class SelectableTextHeightTests: XCTestCase {
    private static let shortOneLine = "Nora asked if we still need extra firewood."
    private static let wrappedOneParagraph =
        "The afternoon crossing at 14:30 leaves from the north pier, takes fifty minutes across the bay, and lands right next to the grocery shop so we can grab bread and soup before driving the last twenty minutes up the ridge."
    private static let longMultiParagraph = [
        "Sam sent the updated autumn ferry timetable and asked which crossing works best for everyone heading up to the lake cabin.",
        "The morning crossing at 09:15 leaves from the south terminal and requires checking in forty minutes early with the car, which would mean leaving town before sunrise.",
        "The midday crossing at 12:00 is currently listed as full for vehicles, though foot passengers still have plenty of deck seats if anyone is taking the coastal bus.",
        "The afternoon crossing at 14:30 leaves from the north pier, takes fifty minutes across the bay, and lands right next to the grocery shop so we can grab bread and soup before driving the last twenty minutes up the ridge.",
        "The late crossing at 18:10 arrives after dark and the gravel lane up to the cabin has two washed-out ruts from last week's rain, so arriving in daylight is much easier.",
        "I checked the weather forecast for Friday afternoon: light wind from the west, dry skies until midnight, and clear visibility across the bay for the 14:30 boat.",
        "Nora already confirmed she can meet us at the north pier by 14:00 with the spare keys and the folded camp chairs in her trunk.",
        "Sam also asked whether anyone is bringing the thermos and paper tickets, since mobile signal drops near the north pier gate.",
    ]

    private func makeAttributed(paragraphs: [String], fontSize: CGFloat, lineSpacing: CGFloat, paragraphGap: CGFloat)
        -> NSAttributedString
    {
        let font = UIFont.systemFont(ofSize: fontSize)
        let out = NSMutableAttributedString()
        for (i, text) in paragraphs.enumerated() {
            let piece = NSMutableAttributedString(string: text, attributes: [.font: font])
            let style = NSMutableParagraphStyle()
            style.lineSpacing = lineSpacing
            if i > 0 { style.paragraphSpacingBefore = paragraphGap }
            piece.addAttribute(.paragraphStyle, value: style, range: NSRange(location: 0, length: piece.length))
            if out.length > 0 { out.append(NSAttributedString(string: "\n")) }
            out.append(piece)
        }
        return out
    }

    /// Actual drawn height of a fresh production `SelectableText.makeTextView()` laid out at `width`.
    private func drawnHeight(of text: NSAttributedString, width: CGFloat) -> CGFloat {
        let view = SelectableText.makeTextView()
        view.textContainer.size = CGSize(width: width, height: .greatestFiniteMagnitude)
        view.attributedText = text
        view.bounds = CGRect(x: 0, y: 0, width: width, height: 10_000)
        view.layoutIfNeeded()
        if let manager = view.textLayoutManager {
            manager.ensureLayout(for: manager.documentRange)
            return manager.usageBoundsForTextContainer.maxY
        }
        return view.sizeThatFits(CGSize(width: width, height: .greatestFiniteMagnitude)).height
    }

    internal func testMeasuredHeightFitsDrawnTextAcrossSizesParagraphsAndWidths() {
        let cases: [(String, [String])] = [
            ("short-1p", [Self.shortOneLine]),
            ("wrapped-1p", [Self.wrappedOneParagraph]),
            ("long-8p", Self.longMultiParagraph),
        ]
        let sizes: [(String, CGFloat)] = [("normal-15", 15), ("normal-17", 17), ("largest-35", 35)]
        let widths: [(String, CGFloat)] = [("duo", 340), ("iphone", 370), ("mac", 560)]

        var failures: [String] = []
        for (caseName, paragraphs) in cases {
            for (sizeName, fontSize) in sizes {
                let attr = makeAttributed(paragraphs: paragraphs, fontSize: fontSize, lineSpacing: 9, paragraphGap: 16)
                let view = SelectableText.makeTextView()
                view.attributedText = attr
                var assigned: NSAttributedString? = attr
                for (widthName, width) in widths {
                    let measured = SelectableText.measureHeight(of: attr, width: width, in: view, assigned: &assigned)
                    let drawn = drawnHeight(of: attr, width: width)
                    let delta = measured - drawn
                    print(
                        String(
                            format: "[STH] %@ %@ %@(%.0f) measured=%.2f drawn=%.2f delta=%.2f",
                            caseName, sizeName, widthName, width, measured, drawn, delta)
                    )
                    if measured < drawn || measured > drawn + 1 {
                        failures.append(
                            String(
                                format: "%@/%@/%@: measured %.2f vs drawn %.2f (delta %.2f pt)",
                                caseName, sizeName, widthName, measured, drawn, delta)
                        )
                    }
                }
            }
        }
        XCTAssertTrue(
            failures.isEmpty,
            "SelectableText height must satisfy drawn <= measured <= drawn + 1:\n" + failures.joined(separator: "\n"))
    }

    internal func testCodeBlockQuoteAndListHeightsFitDrawnText() {
        let codeFont = UIFont.monospacedSystemFont(ofSize: 14, weight: .regular)
        let codeText = NSAttributedString(
            string: (1...12).map { "let line\($0) = computeValue(for: \"sample-item-\($0)\", width: 370)" }.joined(
                separator: "\n"),
            attributes: [.font: codeFont]
        )
        let listStyle = NSMutableParagraphStyle()
        listStyle.lineSpacing = 9
        listStyle.headIndent = 24
        listStyle.firstLineHeadIndent = 0
        listStyle.paragraphSpacingBefore = 8
        let listText = NSAttributedString(
            string: (1...6).map { "\($0).\tItem \($0) with enough wrapped words to span multiple lines cleanly." }
                .joined(separator: "\n"),
            attributes: [.font: UIFont.systemFont(ofSize: 17), .paragraphStyle: listStyle]
        )
        for (name, attr) in [("code", codeText), ("list", listText)] {
            let view = SelectableText.makeTextView()
            view.attributedText = attr
            var assigned: NSAttributedString? = attr
            for width: CGFloat in [340, 370, 560] {
                let measured = SelectableText.measureHeight(of: attr, width: width, in: view, assigned: &assigned)
                let drawn = drawnHeight(of: attr, width: width)
                print(
                    String(
                        format: "[STH] %@ w=%.0f measured=%.2f drawn=%.2f delta=%.2f", name, width, measured, drawn,
                        measured - drawn))
                XCTAssertGreaterThanOrEqual(measured, drawn, "\(name) at width \(width) measured shorter than drawn")
                XCTAssertLessThanOrEqual(
                    measured, drawn + 1, "\(name) at width \(width) measured more than 1 pt taller than drawn")
            }
        }
    }

    internal func testProbeWidthsDoNotTouchDrawingViewAndSelectionSurvivesResize() {
        let attr = makeAttributed(paragraphs: Self.longMultiParagraph, fontSize: 17, lineSpacing: 9, paragraphGap: 16)
        let view = SelectableText.makeTextView()
        view.textContainer.size = CGSize(width: CGFloat(370), height: .greatestFiniteMagnitude)
        view.attributedText = attr
        var assigned: NSAttributedString? = attr
        let initialHeight = SelectableText.measureHeight(of: attr, width: 370, in: view, assigned: &assigned)
        view.bounds = CGRect(x: 0, y: 0, width: 370, height: initialHeight)
        view.layoutIfNeeded()

        // Probe widths (0, negative, infinity) must never mutate textContainer width or selection.
        let picked = NSRange(location: 12, length: 24)
        view.selectedRange = picked
        XCTAssertEqual(SelectableText.measureHeight(of: attr, width: 0, in: view, assigned: &assigned), 0)
        XCTAssertEqual(SelectableText.measureHeight(of: attr, width: -10, in: view, assigned: &assigned), 0)
        XCTAssertEqual(SelectableText.measureHeight(of: attr, width: .infinity, in: view, assigned: &assigned), 0)
        XCTAssertEqual(view.textContainer.size.width, 370, accuracy: 0.5, "probe widths must not mutate textContainer")
        XCTAssertEqual(view.selectedRange, picked, "probe widths must preserve selection")

        // Resize to 520 pt and verify selection survives and container width matches.
        let resizedHeight = SelectableText.measureHeight(of: attr, width: 520, in: view, assigned: &assigned)
        view.bounds = CGRect(x: 0, y: 0, width: 520, height: resizedHeight)
        view.layoutIfNeeded()
        XCTAssertEqual(view.textContainer.size.width, 520, accuracy: 0.5)
        XCTAssertEqual(view.selectedRange, picked, "selection must survive resize")
    }

    /// Measuring the same view at width A -> B -> A (cache hit) -> B (cache hit) must sync `textContainer.size.width`
    /// on every hit so the drawing view never stays stuck wrapping at an older width.
    internal func testCacheHitSyncsContainerWidthAcrossABABTransitions() {
        let attr = makeAttributed(paragraphs: Self.longMultiParagraph, fontSize: 17, lineSpacing: 9, paragraphGap: 16)
        let view = SelectableText.makeTextView()
        view.attributedText = attr
        var assigned: NSAttributedString? = attr
        let widthA: CGFloat = 340
        let widthB: CGFloat = 560
        let expectedA = drawnHeight(of: attr, width: widthA)
        let expectedB = drawnHeight(of: attr, width: widthB)
        XCTAssertGreaterThan(expectedA, expectedB + 100, "test requires distinct wrapped heights at A vs B")

        for (step, width, expected) in [
            ("A1-miss", widthA, expectedA),
            ("B1-miss", widthB, expectedB),
            ("A2-hit", widthA, expectedA),
            ("B2-hit", widthB, expectedB),
        ] {
            let measured = SelectableText.measureHeight(of: attr, width: width, in: view, assigned: &assigned)
            view.bounds = CGRect(x: 0, y: 0, width: width, height: measured)
            view.layoutIfNeeded()
            XCTAssertEqual(view.textContainer.size.width, width, accuracy: 0.5, "\(step): container width must match")
            guard let manager = view.textLayoutManager else {
                XCTFail("expected TextKit 2 layout manager")
                return
            }
            manager.ensureLayout(for: manager.documentRange)
            let actual = manager.usageBoundsForTextContainer.maxY
            XCTAssertEqual(actual, expected, accuracy: 0.5, "\(step): drawn height must match width \(width)")
            XCTAssertGreaterThanOrEqual(measured, actual, "\(step): measured must cover drawn")
            XCTAssertLessThanOrEqual(measured, actual + 1, "\(step): measured must not exceed drawn + 1")
        }
    }

    internal func testLongThreadCachedScrollMeasurementCost() {
        let messages: [NSAttributedString] = (0..<50).map { i in
            makeAttributed(
                paragraphs: Self.longMultiParagraph.map { "[\(i)] \($0)" },
                fontSize: 17,
                lineSpacing: 9,
                paragraphGap: 16
            )
        }
        let view = SelectableText.makeTextView()
        var assigned: NSAttributedString?
        let clock = ContinuousClock()
        let cold = clock.measure {
            for msg in messages {
                _ = SelectableText.measureHeight(of: msg, width: 370, in: view, assigned: &assigned)
            }
        }
        let warm = clock.measure {
            for _ in 0..<200 {
                for msg in messages {
                    _ = SelectableText.measureHeight(of: msg, width: 370, in: view, assigned: &assigned)
                }
            }
        }
        print("[STH] PERF cold50=\(cold) warm10000=\(warm)")
        XCTAssertLessThan(warm, .milliseconds(50), "cached scroll lookups should stay O(1) and sub-50ms for 10k hits")
    }
}
