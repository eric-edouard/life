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
                tv.textContainer.size.width, tv.bounds.width, accuracy: 0.5,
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
                    tv.textContainer.size.width, tv.bounds.width, accuracy: 0.5,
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

    internal func testTotalResizeStepMeasurePlusLayoutAndDraw() {
        let messages: [NSAttributedString] = (0..<10).map { i in
            makeAttributed(
                paragraphs: Self.longMultiParagraph.map { "[c-\(i)] \($0)" },
                fontSize: 17,
                lineSpacing: 9,
                paragraphGap: 16
            )
        }
        let startWidth: CGFloat = 370
        let resizeWidth: CGFloat = 451
        let views: [UITextView] = messages.map { msg in
            let v = SelectableText.makeTextView()
            v.textContainer.size = CGSize(width: startWidth, height: .greatestFiniteMagnitude)
            v.attributedText = msg
            v.bounds = CGRect(x: 0, y: 0, width: startWidth, height: 1100)
            v.layoutIfNeeded()
            if let m = v.textLayoutManager { m.ensureLayout(for: m.documentRange) }
            return v
        }
        var assigned: [NSAttributedString?] = messages.map { $0 }
        let clock = ContinuousClock()
        let dur = clock.measure {
            for i in 0..<10 {
                let h = SelectableText.measureHeight(
                    of: messages[i], width: resizeWidth, in: views[i], assigned: &assigned[i])
                views[i].bounds = CGRect(x: 0, y: 0, width: resizeWidth, height: h)
                views[i].layoutIfNeeded()
                if let m = views[i].textLayoutManager { m.ensureLayout(for: m.documentRange) }
                let renderer = UIGraphicsImageRenderer(
                    size: CGSize(width: views[i].bounds.width, height: min(views[i].bounds.height, 256)))
                _ = renderer.image { ctx in views[i].layer.render(in: ctx.cgContext) }
            }
        }
        let ms = Double(dur.components.seconds) * 1000 + Double(dur.components.attoseconds) / 1e15
        #if DEBUG
            let buildType = "Debug"
        #else
            let buildType = "Release"
        #endif
        print(String(format: "[STH] TOTAL10_C(%@)=%.2fms", buildType, ms))
    }
}
