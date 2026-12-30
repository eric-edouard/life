@testable import LifeUI
import SwiftUI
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
        XCTAssertEqual(
            view.textContainer.size.width, 370, accuracy: 0.001, "probe widths must not mutate textContainer")
        XCTAssertEqual(view.selectedRange, picked, "probe widths must preserve selection")

        // Resize to 520 pt and verify selection survives and container width matches.
        let resizedHeight = SelectableText.measureHeight(of: attr, width: 520, in: view, assigned: &assigned)
        view.bounds = CGRect(x: 0, y: 0, width: 520, height: resizedHeight)
        view.layoutIfNeeded()
        XCTAssertEqual(view.textContainer.size.width, 520, accuracy: 0.001)
        XCTAssertEqual(view.selectedRange, picked, "selection must survive resize")
    }

    /// A height asked for a width the view never gets (its bounds don't change) must not leave its words wrapped there:
    /// on the iPhone Duo an answer drew one word wide, over the next bubble (the owner, 29 Dec 2026).
    internal func testMeasuringAnotherWidthNeverLeavesTheWordsWrappedThere() {
        let attr = makeAttributed(paragraphs: Self.longMultiParagraph, fontSize: 17, lineSpacing: 9, paragraphGap: 16)
        let view = SelectableText.makeTextView()
        view.attributedText = attr
        var assigned: NSAttributedString? = attr
        let height = SelectableText.measureHeight(of: attr, width: 370, in: view, assigned: &assigned)
        view.bounds = CGRect(x: 0, y: 0, width: 370, height: height)
        view.layoutIfNeeded()
        for pass in ["measured", "cached"] {
            _ = SelectableText.measureHeight(of: attr, width: 60, in: view, assigned: &assigned)
            if pass == "cached" {
                XCTAssertEqual(view.textContainer.size.width, 370, accuracy: 0.001)
                XCTAssertFalse(view.layer.needsLayout(), "a cached probe must not invalidate the drawn text")
            }
            view.layoutIfNeeded()
            XCTAssertEqual(
                view.textContainer.size.width, 370, accuracy: 0.001, "\(pass): words wrap at the view's width")
        }
        // Streaming measures at the view's own width again and again: that asks for no layout of its own.
        _ = SelectableText.measureHeight(of: attr, width: 370, in: view, assigned: &assigned)
        XCTAssertFalse(view.layer.needsLayout(), "measuring at the view's own width asks for no layout")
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
            XCTAssertEqual(view.textContainer.size.width, width, accuracy: 0.001, "\(step): container width must match")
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

    private func findTextViews(in root: UIView) -> [UITextView] {
        var found: [UITextView] = []
        if let tv = root as? UITextView { found.append(tv) }
        for sub in root.subviews { found += findTextViews(in: sub) }
        return found
    }

    private func mount(_ host: UIHostingController<AnyView>, size: CGSize) -> () -> Void {
        if let scene = UIApplication.shared.connectedScenes.compactMap({ $0 as? UIWindowScene }).first {
            let window = UIWindow(windowScene: scene)
            window.frame = CGRect(origin: .zero, size: size)
            window.rootViewController = host
            window.makeKeyAndVisible()
            host.view.frame = window.bounds
            return { window.isHidden = true }
        }
        let container = UIView(frame: CGRect(origin: .zero, size: size))
        host.view.frame = container.bounds
        container.addSubview(host.view)
        return { host.view.removeFromSuperview() }
    }

    private func assertHostedTextViewFits(_ host: UIHostingController<AnyView>, size: CGSize, label: String) {
        let unmount = mount(host, size: size)
        defer { unmount() }
        host.view.setNeedsLayout()
        host.view.layoutIfNeeded()
        RunLoop.main.run(until: Date().addingTimeInterval(0.05))
        host.view.layoutIfNeeded()

        let textViews = findTextViews(in: host.view)
        XCTAssertFalse(textViews.isEmpty, "\(label): expected hosted UITextView")
        for tv in textViews {
            XCTAssertGreaterThan(tv.bounds.width, 0, "\(label): bounds width must be positive")
            XCTAssertEqual(
                tv.textContainer.size.width, tv.bounds.width, accuracy: 0.001,
                "\(label): container width \(tv.textContainer.size.width) != bounds width \(tv.bounds.width)")
            if let manager = tv.textLayoutManager {
                manager.ensureLayout(for: manager.documentRange)
                let drawn = manager.usageBoundsForTextContainer.maxY
                print(
                    String(
                        format: "[STH] HOST %@ bounds=(%.1f,%.1f) containerW=%.1f drawn=%.2f",
                        label, tv.bounds.width, tv.bounds.height, tv.textContainer.size.width, drawn))
                XCTAssertLessThanOrEqual(
                    drawn, tv.bounds.height + 0.5,
                    "\(label): drawn height \(drawn) exceeds bounds height \(tv.bounds.height)")
            }
        }
    }

    /// Real `UIHostingController` checks: `ViewThatFits`, `HStack` beside a flexible neighbour, and resizing `A -> B -> A`.
    internal func testSwiftUIHostedLayoutsKeepContainerWidthInSync() {
        let attr = makeAttributed(paragraphs: Self.longMultiParagraph, fontSize: 17, lineSpacing: 9, paragraphGap: 16)

        // 1. Inside ViewThatFits (probes multiple branches before choosing one)
        let vtfHost = UIHostingController(
            rootView: AnyView(
                ViewThatFits(in: .horizontal) {
                    SelectableText(text: attr).frame(width: 560)
                    SelectableText(text: attr).frame(width: 340)
                }
                .frame(maxWidth: .infinity, alignment: .leading)
            )
        )
        assertHostedTextViewFits(vtfHost, size: CGSize(width: 380, height: 1400), label: "ViewThatFits")

        // 2. Inside HStack beside a flexible neighbour
        let hstackHost = UIHostingController(
            rootView: AnyView(
                HStack(alignment: .top, spacing: 12) {
                    SelectableText(text: attr)
                    Text("Flexible neighbour text that competes for horizontal space in the row")
                        .frame(maxWidth: .infinity, alignment: .leading)
                }
                .frame(maxWidth: .infinity, alignment: .leading)
            )
        )
        assertHostedTextViewFits(hstackHost, size: CGSize(width: 420, height: 1600), label: "HStack-flexible")

        // 3. Same hosted view resized A -> B -> A (340 -> 560 -> 340)
        let resizeHost = UIHostingController(
            rootView: AnyView(
                VStack(alignment: .leading) {
                    SelectableText(text: attr)
                }
                .frame(maxWidth: .infinity, alignment: .leading)
            )
        )
        let unmount = mount(resizeHost, size: CGSize(width: 340, height: 1600))
        defer { unmount() }
        for (step, width) in [("resize-A1", CGFloat(340)), ("resize-B1", CGFloat(560)), ("resize-A2", CGFloat(340))] {
            let bounds = CGRect(x: 0, y: 0, width: width, height: 1600)
            resizeHost.view.window?.frame = bounds
            resizeHost.view.superview?.frame = bounds
            resizeHost.view.frame = bounds
            resizeHost.view.setNeedsLayout()
            resizeHost.view.layoutIfNeeded()
            RunLoop.main.run(until: Date().addingTimeInterval(0.05))
            resizeHost.view.layoutIfNeeded()
            let textViews = findTextViews(in: resizeHost.view)
            XCTAssertFalse(textViews.isEmpty, "\(step): expected hosted UITextView")
            for tv in textViews {
                XCTAssertEqual(
                    tv.textContainer.size.width, tv.bounds.width, accuracy: 0.001,
                    "\(step): container width \(tv.textContainer.size.width) != bounds width \(tv.bounds.width)")
                if let manager = tv.textLayoutManager {
                    manager.ensureLayout(for: manager.documentRange)
                    let drawn = manager.usageBoundsForTextContainer.maxY
                    print(
                        String(
                            format: "[STH] HOST %@ bounds=(%.1f,%.1f) containerW=%.1f drawn=%.2f",
                            step, tv.bounds.width, tv.bounds.height, tv.textContainer.size.width, drawn))
                    XCTAssertLessThanOrEqual(
                        drawn, tv.bounds.height + 0.5,
                        "\(step): drawn height \(drawn) exceeds bounds height \(tv.bounds.height)")
                }
            }
        }
    }

    /// Builds a 2-word attributed string whose TextKit 2 wrapping threshold sits strictly between `narrower` and `wider`,
    /// using binary search on positive kerning of the final space against TextKit 2 itself.
    private func makeWrappingBoundaryText(wider: CGFloat, narrower: CGFloat, tag: String) -> NSAttributedString {
        let font = UIFont.systemFont(ofSize: 17)
        let style = NSMutableParagraphStyle()
        style.lineSpacing = 9
        let full = "[\(tag)] Autumn ferry crossing end"
        let spaceRange = (full as NSString).range(of: " ", options: .backwards)
        func candidate(kern: CGFloat) -> NSAttributedString {
            let attr = NSMutableAttributedString(
                string: full, attributes: [.font: font, .paragraphStyle: style])
            attr.addAttribute(.kern, value: kern, range: spaceRange)
            return attr
        }
        let oneLine = drawnHeight(of: candidate(kern: 0), width: 1000)
        var lo: CGFloat = 0
        var hi: CGFloat = 200
        for _ in 0..<20 {
            let mid = (lo + hi) / 2
            if drawnHeight(of: candidate(kern: mid), width: wider) > oneLine + 5 {
                hi = mid
            } else {
                lo = mid
            }
        }
        // `lo` fits on 1 line at `wider`; step back slightly so it stays strictly inside `(narrower, wider)`.
        let nudge = (wider - narrower) * 0.25
        return candidate(kern: lo - nudge)
    }

    /// Regression for sub-point width drift across two views: a view whose container starts at 360.4 measured at 360.0
    /// must update its container to 360.0 before measuring and caching, so a second view drawing at 360.0 never gets
    /// the shorter 360.4 height.
    internal func testSubPointWidthChange360_4To360_0AcrossTwoViewsDoesNotPoisonCache() {
        let attr = makeWrappingBoundaryText(wider: 360.4, narrower: 360.0, tag: "two-view")
        let drawnAt360_4 = drawnHeight(of: attr, width: 360.4)
        let expectedAt360 = drawnHeight(of: attr, width: 360.0)
        XCTAssertGreaterThan(expectedAt360, drawnAt360_4 + 5, "text must wrap one more line at 360.0 than at 360.4")

        let view1 = SelectableText.makeTextView()
        view1.textContainer.size = CGSize(width: CGFloat(360.4), height: .greatestFiniteMagnitude)
        view1.attributedText = attr
        var assigned1: NSAttributedString? = attr

        let measured1 = SelectableText.measureHeight(of: attr, width: 360.0, in: view1, assigned: &assigned1)
        XCTAssertEqual(view1.textContainer.size.width, 360.0, accuracy: 0.001)
        XCTAssertGreaterThanOrEqual(measured1, expectedAt360)
        XCTAssertLessThanOrEqual(measured1, expectedAt360 + 1)

        // Second view hits the shared cache at 360.0 and must get a height covering its actual drawn lines.
        let view2 = SelectableText.makeTextView()
        view2.attributedText = attr
        var assigned2: NSAttributedString? = attr
        let measured2 = SelectableText.measureHeight(of: attr, width: 360.0, in: view2, assigned: &assigned2)
        view2.bounds = CGRect(x: 0, y: 0, width: 360.0, height: measured2)
        view2.layoutIfNeeded()
        XCTAssertEqual(view2.textContainer.size.width, 360.0, accuracy: 0.001)
        XCTAssertGreaterThanOrEqual(measured2, expectedAt360)
        XCTAssertLessThanOrEqual(measured2, expectedAt360 + 1)
    }

    /// Regression for cumulative sub-point width drift on one view: 360.0 -> 359.6 -> 359.4 must update the container
    /// and re-measure at each step so the final 359.4 width never wraps past its measured height.
    internal func testSubPointWidthStep360_0To359_6To359_4OnOneView() {
        let attr = makeWrappingBoundaryText(wider: 359.6, narrower: 359.4, tag: "one-view")
        let drawnAt360 = drawnHeight(of: attr, width: 360.0)
        let drawnAt359_4 = drawnHeight(of: attr, width: 359.4)
        XCTAssertGreaterThan(drawnAt359_4, drawnAt360 + 5, "text must wrap one more line at 359.4 than at 360.0")

        let view = SelectableText.makeTextView()
        view.attributedText = attr
        var assigned: NSAttributedString? = attr
        for width: CGFloat in [360.0, 359.6, 359.4] {
            let expected = drawnHeight(of: attr, width: width)
            let measured = SelectableText.measureHeight(of: attr, width: width, in: view, assigned: &assigned)
            view.bounds = CGRect(x: 0, y: 0, width: width, height: measured)
            view.layoutIfNeeded()
            XCTAssertEqual(view.textContainer.size.width, width, accuracy: 0.001)
            XCTAssertGreaterThanOrEqual(measured, expected, "width \(width): measured \(measured) < drawn \(expected)")
            XCTAssertLessThanOrEqual(measured, expected + 1)
        }
    }

    /// An answer keeps its height as its last words come in: nothing moves once it is written.
    internal func testAWrittenAnswerIsAsHighAsWhileItIsWritten() async throws {
        let text =
            "Five errands for Friday.\n\n" + Self.longMultiParagraph.prefix(3).joined(separator: "\n\n")
            + "\n\n## Then\n\n- Bread\n- Soup\n\n> The van fits in the yard.\n\nThat is all."
        var (heights, passages): ([CGFloat], [Int]) = ([], [])
        for isLive in [true, false] {
            let host = UIHostingController(rootView: AnyView(MarkdownView(text: text, isAnswer: true, isLive: isLive)))
            let unmount = mount(host, size: CGSize(width: 340, height: 1600))
            defer { unmount() }
            // Nothing asks a window made by hand for its layout. The words are parsed off the main actor.
            for _ in 0..<40 where findTextViews(in: host.view).isEmpty {
                try await Task.sleep(for: .milliseconds(50))
                host.view.setNeedsLayout()
                host.view.layoutIfNeeded()
            }
            XCTAssertFalse(findTextViews(in: host.view).isEmpty, "the words are drawn")
            heights.append(host.sizeThatFits(in: CGSize(width: 340, height: 10_000)).height)
            passages.append(findTextViews(in: host.view).count)
        }
        XCTAssertGreaterThan(passages[0], passages[1], "block by block while it is written, then as a whole")
        // Each passage's height is a whole point.
        XCTAssertEqual(heights[0], heights[1], accuracy: CGFloat(passages[0]))
    }

    /// New words of a live answer fade in under a mask alone: the same heights, and no layout or measure more than
    /// without the fade.
    internal func testNewWordsFadeInWithoutAnotherLayout() async throws {
        let words = Self.longMultiParagraph[3].split(separator: " ").map(String.init)
        func write(revealing: Bool) -> (heights: [CGFloat], layouts: Int, view: WidthSyncedTextView) {
            let view = SelectableText.makeTextView()
            view.revealsNewWords = revealing
            var (assigned, heights): (NSAttributedString?, [CGFloat]) = (nil, [])
            var layouts = 0
            for count in stride(from: 4, through: words.count, by: 4) {
                let text = makeAttributed(
                    paragraphs: [words.prefix(count).joined(separator: " ")], fontSize: 17, lineSpacing: 9,
                    paragraphGap: 0)
                let height = SelectableText.measureHeight(of: text, width: 340, in: view, assigned: &assigned)
                heights.append(height)
                // A height known already sets no words, as SwiftUI's update then does.
                if assigned !== text {
                    view.take(text)
                    assigned = text
                }
                view.frame = CGRect(x: 0, y: 0, width: 340, height: height)
                view.layoutIfNeeded()
                layouts += view.layer.needsLayout() ? 1 : 0
            }
            return (heights, layouts, view)
        }
        let (still, fading) = (write(revealing: false), write(revealing: true))
        XCTAssertEqual(still.heights, fading.heights)
        XCTAssertEqual(still.layouts, 0)
        XCTAssertEqual(fading.layouts, 0, "the mask asks for no layout")
        XCTAssertNotNil(still.view.textLayoutManager, "TextKit 2, which the mask reads")
        XCTAssertNil(still.view.layer.mask)
        XCTAssertNotNil(fading.view.layer.mask)

        // Every line of new words has its one fade, the last one too.
        let wrapped = SelectableText.makeTextView()
        (wrapped.revealsNewWords, wrapped.frame) = (true, CGRect(x: 0, y: 0, width: 340, height: 300))
        wrapped.take(
            makeAttributed(paragraphs: [Self.wrappedOneParagraph], fontSize: 17, lineSpacing: 9, paragraphGap: 0))
        wrapped.layoutIfNeeded()
        let fades = (wrapped.layer.mask?.sublayers ?? []).filter { $0 is CAGradientLayer }.map(\.frame.minY)
        XCTAssertGreaterThan(fades.count, 2)
        XCTAssertEqual(fades, Set(fades).sorted(), "one fade a line, from the top")
        try await Task.sleep(for: .seconds(HeardWords.revealDuration + 0.3))
        XCTAssertNil(fading.view.layer.mask, "nothing stays over words that are in")

        // Words written over (a link's address folding away) keep no ink of their own.
        var ink = NewWordsMask()
        ink.grew(from: 0, to: 50, at: 0)
        ink.grew(from: 50, to: 10, at: 0.01)
        XCTAssertNil(ink.ends)

        // An answer that comes whole, or that he comes back to, stands at once.
        let whole = SelectableText.makeTextView()
        (whole.revealsNewWords, whole.frame) = (true, CGRect(x: 0, y: 0, width: 340, height: 900))
        whole.take(makeAttributed(paragraphs: Self.longMultiParagraph, fontSize: 17, lineSpacing: 9, paragraphGap: 9))
        whole.layoutIfNeeded()
        XCTAssertNil(whole.layer.mask)
    }
}
