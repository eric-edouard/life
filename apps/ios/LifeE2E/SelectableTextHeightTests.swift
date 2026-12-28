import CoreText
@testable import LifeUI
import UIKit
import XCTest

/// Verifies `SelectableText.measureHeight(of:width:)` never measures shorter than what `UITextView(usingTextLayoutManager: true)`
/// actually draws (at normal and largest text sizes, short and long, one and several paragraphs, phone/Duo/Mac widths).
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

    /// Actual drawn height of a TextKit 2 `UITextView` configured identically to `SelectableText.makeUIView`.
    private func drawnHeight(of text: NSAttributedString, width: CGFloat) -> CGFloat {
        let view = UITextView(usingTextLayoutManager: true)
        view.isEditable = false
        view.isSelectable = true
        view.isScrollEnabled = false
        view.textContainerInset = .zero
        view.textContainer.lineFragmentPadding = 0
        view.textContainer.heightTracksTextView = false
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
        // Normal (17 pt threadBody / 15 pt body15) and largest Dynamic Type (~35 pt AX5), across Duo/iPhone/Mac widths.
        let sizes: [(String, CGFloat)] = [("normal-15", 15), ("normal-17", 17), ("largest-35", 35)]
        let widths: [(String, CGFloat)] = [("duo", 340), ("iphone", 370), ("mac", 560)]

        var failures: [String] = []
        for (caseName, paragraphs) in cases {
            for (sizeName, fontSize) in sizes {
                let attr = makeAttributed(paragraphs: paragraphs, fontSize: fontSize, lineSpacing: 9, paragraphGap: 16)
                for (widthName, width) in widths {
                    let measured = SelectableText.measureHeight(of: attr, width: width)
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
                                caseName, sizeName, widthName, measured, drawn, measured - drawn)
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
            for width: CGFloat in [340, 370, 560] {
                let measured = SelectableText.measureHeight(of: attr, width: width)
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

    internal func testUncachedResizeStepCoreTextVsTextKit2() {
        let messages: [NSAttributedString] = (0..<10).map { i in
            makeAttributed(
                paragraphs: Self.longMultiParagraph.map { "[resize-\(i)] \($0)" },
                fontSize: 17,
                lineSpacing: 9,
                paragraphGap: 16
            )
        }
        let resizeWidth: CGFloat = 413
        let clock = ContinuousClock()
        let coreText = clock.measure {
            for msg in messages {
                let framesetter = CTFramesetterCreateWithAttributedString(msg)
                _ = ceil(
                    CTFramesetterSuggestFrameSizeWithConstraints(
                        framesetter,
                        CFRange(location: 0, length: 0),
                        nil,
                        CGSize(width: resizeWidth, height: .greatestFiniteMagnitude),
                        nil
                    ).height
                )
            }
        }
        let textKit2 = clock.measure {
            for msg in messages {
                _ = SelectableText.measureHeight(of: msg, width: resizeWidth)
            }
        }
        let ctMs = Double(coreText.components.seconds) * 1000 + Double(coreText.components.attoseconds) / 1e15
        let tk2Ms = Double(textKit2.components.seconds) * 1000 + Double(textKit2.components.attoseconds) / 1e15
        print(
            String(
                format: "[STH] RESIZE10 coreText=%.2fms textKit2=%.2fms delta=%.2fms",
                ctMs, tk2Ms, tk2Ms - ctMs)
        )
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
        let clock = ContinuousClock()
        let cold = clock.measure {
            for msg in messages {
                _ = SelectableText.measureHeight(of: msg, width: 370)
            }
        }
        let warm = clock.measure {
            for _ in 0..<200 {
                for msg in messages {
                    _ = SelectableText.measureHeight(of: msg, width: 370)
                }
            }
        }
        print("[STH] PERF cold50=\(cold) warm10000=\(warm)")
        XCTAssertLessThan(warm, .milliseconds(50), "cached scroll lookups should stay O(1) and sub-50ms for 10k hits")
    }
}
