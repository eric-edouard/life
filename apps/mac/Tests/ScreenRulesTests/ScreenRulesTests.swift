import CoreGraphics
import Foundation
import Testing

@testable import ScreenRules

private func inputs(_ json: String) throws -> [ScreenInput] {
    try JSONDecoder().decode(ScreenLine.self, from: Data(#"{"inputs":\#(json)}"#.utf8)).inputs ?? []
}

struct ScreenHandTests {
    /// The second display, left of the first and higher: its own origin, never the main display's.
    private let display = CGRect(x: -1000, y: -200, width: 1000, height: 500)

    @Test func aDragCutShortLetsGoOfTheButton() throws {
        var hand = ScreenHand()
        let start = CGPoint(x: -750, y: 50)
        let end = CGPoint(x: -500, y: 175)
        let acts = try inputs(
            #"""
            [{"kind":"button","button":"left","isDown":true,"clicks":1,"x":0.25,"y":0.5},
             {"kind":"move","x":0.5,"y":0.75}]
            """#
        ).flatMap { hand.acts($0, on: display) }
        #expect(
            acts == [
                .moved(start), .button(.left, isDown: true, start, clicks: 1, []), .dragged(.left, end),
            ])
        #expect(hand.letGo() == [.button(.left, isDown: false, end, clicks: 1, [])])
        #expect(hand.letGo().isEmpty)
    }

    @Test func aButtonLetGoTwiceOrNeverPressedDoesNothing() throws {
        var hand = ScreenHand()
        let up = try inputs(#"[{"kind":"button","button":"right","isDown":false,"clicks":1,"x":0,"y":0}]"#)[0]
        #expect(hand.acts(up, on: display).isEmpty)
    }

    @Test func theFarEdgeStaysOnTheDisplay() throws {
        var hand = ScreenHand()
        let far = try inputs(#"[{"kind":"move","x":1,"y":1}]"#)[0]
        #expect(hand.acts(far, on: display) == [.moved(CGPoint(x: -1, y: 299))])
    }

    @Test func wordsKeysAndScrollsAreWhole() throws {
        var hand = ScreenHand()
        let acts = try inputs(
            #"""
            [{"kind":"text","text":"héllo"},{"kind":"key","key":"c","modifiers":["command"]},
             {"kind":"scroll","dx":0,"dy":-30,"x":0,"y":0}]
            """#
        ).flatMap { hand.acts($0, on: display) }
        #expect(
            acts == [
                .typed("héllo"), .pressed("c", [.command]), .moved(CGPoint(x: -1000, y: -200)),
                .scrolled(dx: 0, dy: -30),
            ])
        #expect(hand.letGo().isEmpty)
    }
}

struct ScreenFrameTests {
    @Test func aPictureIsItsLengthKindNumberAndBytes() {
        #expect(
            ScreenFrame.picture(258, isKey: true, Data([9, 8])) == Data([0, 0, 0, 7, 3, 0, 0, 1, 2, 9, 8]))
        #expect(ScreenFrame.still(Data([255, 216])) == Data([0, 0, 0, 3, 7, 255, 216]))
        #expect(ScreenFrame.end(.noDisplay) == Data([0, 0, 0, 21, 5]) + Data(#"{"why":"no-display"}"#.utf8))
        let clipboard = ScreenFrame.clipboard(.init(kind: .image))
        #expect(clipboard.prefix(5) == Data([0, 0, 0, 17, 8]))
        #expect(String(data: clipboard.dropFirst(5), encoding: .utf8) == #"{"kind":"image"}"#)
    }

    @Test func aDisplayFitsWithEvenSides() {
        #expect(ScreenFrame.fitted(width: 3024, height: 1964) == (1920, 1246))
        #expect(ScreenFrame.fitted(width: 1512, height: 982, longest: 640) == (640, 414))
        #expect(ScreenFrame.fitted(width: 1279, height: 801) == (1278, 800))
        #expect(ScreenFrame.fitted(width: 1080, height: 3840) == (540, 1920))
    }
}

struct PictureTurnTests {
    @Test func aDroppedPictureIsStillOwedAndStillWhole() {
        var turn = PictureTurn()
        turn.owe()
        #expect(turn.isReady)
        let isFirstWhole = turn.start()
        #expect(isFirstWhole)
        #expect(!turn.isReady)
        turn.dropped()
        #expect(turn.isReady)
        let isAgainWhole = turn.start()
        #expect(isAgainWhole)
        turn.encoded()
        #expect(!turn.isReady)
        turn.owe()
        let isNextWhole = turn.start()
        #expect(!isNextWhole)
        turn.dropped()
        let isStillPartial = turn.start()
        #expect(!isStillPartial)
        // Asked for while one is being encoded: the next is whole.
        turn.wantWhole()
        turn.encoded()
        turn.owe()
        let isAsked = turn.start()
        #expect(isAsked)
    }

    @Test func anotherSizeLeavesNothingOfTheEncodingBefore() {
        var turn = PictureTurn()
        turn.owe()
        _ = turn.start()
        turn.restart()
        turn.owe()
        #expect(turn.isReady)
        let isWhole = turn.start()
        #expect(isWhole)
    }
}

struct PictureFlowTests {
    /// A moving screen for `seconds` over a link of `bitsPerSecond` and `delay` each way: the oldest picture he saw past the
    /// first `settling` seconds, and the bytes most ever on their way.
    private func played(_ bitsPerSecond: Double, delay: Double, seconds: Double = 40, settling: Double = 10) -> (
        age: Double, onItsWay: Int, shown: Int
    ) {
        var flow = PictureFlow()
        var seq: UInt32 = 0
        var linkFreeAt = 0.0
        var acks: [(at: Double, seq: UInt32, bytes: Int)] = []
        var (oldest, onItsWay, most, shown) = (0.0, 0, 0, 0)
        for tick in 0..<Int(seconds * 30) {
            let now = Double(tick) / 30
            while let ack = acks.first, ack.at <= now {
                acks.removeFirst()
                onItsWay -= ack.bytes
                flow.acknowledged(ack.seq, at: ack.at)
            }
            guard flow.hasRoom(at: now) else { continue }
            seq += 1
            // The encoder gives a second's bits over a second's pictures, the first one whole and large.
            let bytes = seq == 1 ? 120_000 : flow.bitsPerSecond / 8 / 30
            flow.sent(seq, bytes: bytes, at: now)
            onItsWay += bytes
            most = max(most, onItsWay)
            linkFreeAt = max(linkFreeAt, now) + Double(bytes) * 8 / bitsPerSecond
            let seen = linkFreeAt + delay
            if now > settling {
                oldest = max(oldest, seen - now)
                shown += 1
            }
            acks.append((seen + delay, seq, bytes))
        }
        return (oldest, most, shown)
    }

    @Test(arguments: [(500_000.0, 0.08), (1_000_000, 0.15), (2_000_000, 0.05), (20_000_000, 0.03)])
    func aPictureStaysUnderASecondOldOnAnyLink(link: (bits: Double, delay: Double)) {
        let result = played(link.bits, delay: link.delay)
        #expect(result.age < 1)
        #expect(result.onItsWay <= 2 * PictureFlow.most)
        #expect(result.shown > 100)
    }

    @Test func aPhoneThatStopsAnsweringStopsThePictures() {
        var flow = PictureFlow()
        var sent = 0
        for seq in 1...1000 where flow.hasRoom(at: Double(seq) / 30) {
            flow.sent(UInt32(seq), bytes: 16_000, at: Double(seq) / 30)
            sent += 1
        }
        #expect(sent < 20)
        flow.acknowledged(UInt32(sent), at: 40)
        let hasRoom = flow.hasRoom(at: 40)
        #expect(hasRoom)
    }

    /// A moving screen, or a still one (`isMoving` false, a small change a second), over a link whose rate is
    /// `bits(second)`, the phone answering as the app does: at most each 120 ms, one answer on its way at a time.
    private func watched(
        isDirect: Bool, isMoving: Bool = true, delay: Double = 0.02, seconds: Double = 40, bits: (Double) -> Double
    ) -> (flow: PictureFlow, ages: [(at: Double, age: Double)]) {
        var flow = PictureFlow()
        flow.isDirect = isDirect
        var seq: UInt32 = 0
        var (linkFreeAt, nextPicture, free) = (0.0, 0.0, 0.0)
        var arriving: [(at: Double, seq: UInt32)] = []
        var answers: [(at: Double, seq: UInt32)] = []
        var (drawn, answered, answerAt) = (UInt32(0), UInt32(0), Double.infinity)
        var ages: [(at: Double, age: Double)] = []
        for tick in 0..<Int(seconds * 1000) {
            let now = Double(tick) / 1000
            while let first = arriving.first, first.at <= now {
                arriving.removeFirst()
                drawn = first.seq
                answerAt = min(answerAt, now + 0.12)
            }
            while let first = answers.first, first.at <= now {
                answers.removeFirst()
                flow.acknowledged(first.seq, at: now)
            }
            if now >= answerAt, now >= free, drawn != answered {
                answers.append((now + delay, drawn))
                (answered, free, answerAt) = (drawn, now + 2 * delay, .infinity)
            }
            guard now >= nextPicture, flow.hasRoom(at: now) else { continue }
            nextPicture = now + (isMoving ? 1 / Double(flow.picturesASecond) - 0.0005 : 1)
            seq += 1
            // The hardware gives about seven tenths of what it is allowed; a still screen's beat is next to nothing.
            let bytes = seq == 1 ? 80_000 : isMoving ? flow.bitsPerSecond / 8 * 7 / 10 / flow.picturesASecond : 3000
            flow.sent(seq, bytes: bytes, at: now)
            linkFreeAt = max(linkFreeAt, now) + Double(bytes) * 8 / bits(now)
            arriving.append((linkFreeAt + delay, seq))
            ages.append((now, linkFreeAt + delay - now))
        }
        return (flow, ages)
    }

    private func oldest(_ ages: [(at: Double, age: Double)], from: Double) -> Double {
        ages.filter { $0.at > from }.map(\.age).max() ?? 0
    }

    @Test func aGoodDirectLinkTakesAFinerAndSmootherPicture() {
        let (flow, ages) = watched(isDirect: true) { _ in 40_000_000 }
        #expect(flow.bitsPerSecond == 12_000_000)
        #expect(flow.longestSide == 2560)
        #expect(flow.picturesASecond == 60)
        #expect(oldest(ages, from: 5) < 0.5)
    }

    @Test func throughARelayAViewStaysAsItWas() {
        let flow = watched(isDirect: false) { _ in 40_000_000 }.flow
        #expect(flow.bitsPerSecond <= 4_000_000)
        #expect(flow.longestSide == 1920)
        #expect(flow.picturesASecond == 30)
    }

    @Test func aDirectRateJustOverTheRelaysComesDownWithTheRelay() {
        var flow = PictureFlow()
        flow.isDirect = true
        var seq: UInt32 = 0
        // Grown until it first passes the relay's ceiling: less than a tenth over it.
        while flow.bitsPerSecond <= 4_000_000 {
            let now = Double(seq) / 10
            seq += 1
            flow.sent(seq, bytes: flow.bitsPerSecond / 80, at: now)
            flow.acknowledged(seq, at: now + 0.05)
        }
        let set = flow.bitsPerSecond
        #expect(set < 4_400_000)
        flow.isDirect = false
        #expect(flow.bitsPerSecond == 4_000_000)
        #expect(PictureFlow.isWorthSetting(flow.bitsPerSecond, over: set))
        #expect(!PictureFlow.isWorthSetting(set, over: flow.bitsPerSecond))
    }

    @Test func aStillScreenAsksNoMoreOfTheLink() {
        let flow = watched(isDirect: true, isMoving: false) { _ in 40_000_000 }.flow
        #expect(flow.bitsPerSecond == 2_000_000)
        #expect(flow.picturesASecond == 30)
    }

    @Test(arguments: [(500_000.0, 0.08), (1_000_000, 0.12), (4_000_000, 0.06)])
    func aSlowDirectLinkStaysUnderASecondOld(link: (bits: Double, delay: Double)) {
        let (flow, ages) = watched(isDirect: true, delay: link.delay) { _ in link.bits }
        #expect(oldest(ages, from: 10) < 1)
        #expect(flow.bitsPerSecond < 2 * Int(link.bits))
        // Fewer pixels where the link can't feed the finer picture.
        if link.bits < 1_000_000 { #expect(flow.longestSide == 1920) }
    }

    @Test func aLinkThatTurnsSlowIsSoonCaughtUpWith() {
        let (flow, ages) = watched(isDirect: true) { $0 < 20 ? 40_000_000 : 1_000_000 }
        // What was on its way when it turned arrives late, once.
        #expect(oldest(ages, from: 20) < 4)
        #expect(oldest(ages, from: 26) < 1)
        #expect(flow.picturesASecond == 30)
    }
}

struct ScreenClipboardTests {
    @Test func classifiesEmptyImageTextAndOversized() {
        #expect(ScreenClipboard.read(text: nil, hasImage: false) == .init(kind: .empty))
        #expect(ScreenClipboard.read(text: "", hasImage: false) == .init(kind: .empty))
        #expect(ScreenClipboard.read(text: nil, hasImage: true) == .init(kind: .image))
        #expect(ScreenClipboard.read(text: "", hasImage: true) == .init(kind: .image))

        let exact = String(repeating: "a", count: ScreenClipboard.maxBytes)
        let readExact = ScreenClipboard.read(text: exact, hasImage: false)
        #expect(readExact.kind == .text)
        #expect(readExact.text == exact)
        #expect(readExact.preview?.hasSuffix("…") == true)

        let over = exact + "b"
        #expect(ScreenClipboard.read(text: over, hasImage: true) == .init(kind: .tooLarge))
    }

    @Test func previewCollapsesWhitespaceAndTruncatesCleanly() {
        #expect(ScreenClipboard.preview(of: "  hello\n\tworld  ") == "hello world")
        let long = String(repeating: "x", count: 60)
        let preview = ScreenClipboard.preview(of: long, maxChars: 10)
        #expect(preview == "xxxxxxxxxx…")
    }

    @Test func validateWriteEnforcesNonEmptyUtf8AndCap() {
        #expect(ScreenClipboard.validateWrite(Data()) == nil)
        #expect(ScreenClipboard.validateWrite(Data([0xff, 0xfe])) == nil)
        let ok = Data(repeating: 0x61, count: ScreenClipboard.maxBytes)
        #expect(ScreenClipboard.validateWrite(ok)?.count == ScreenClipboard.maxBytes)
        let over = Data(repeating: 0x61, count: ScreenClipboard.maxBytes + 1)
        #expect(ScreenClipboard.validateWrite(over) == nil)
    }
}

struct ScreenPhoneDisplayTests {
    @Test func clampsPortraitDimensionsPreservingAspectRatioAndEvenSides() {
        // Typical iPhone Pro logical portrait size stays exact (even).
        let pro = ScreenPhoneDisplay.clamp(width: 393, height: 852)
        #expect(pro == .init(width: 392, height: 852))
        #expect((pro.pixelWidth, pro.pixelHeight) == (784, 1704))

        // Landscape input is normalized to portrait.
        #expect(ScreenPhoneDisplay.clamp(width: 852, height: 393) == .init(width: 392, height: 852))

        // Tiny input scales up to minimums.
        let tiny = ScreenPhoneDisplay.clamp(width: 100, height: 200)
        #expect(tiny.width >= ScreenPhoneDisplay.minWidth && tiny.height >= ScreenPhoneDisplay.minHeight)
        #expect(tiny.width.isMultiple(of: 2) && tiny.height.isMultiple(of: 2))

        // Huge input scales down to maximums.
        let huge = ScreenPhoneDisplay.clamp(width: 2000, height: 4000)
        #expect(huge.width <= ScreenPhoneDisplay.maxWidth && huge.height <= ScreenPhoneDisplay.maxHeight)
        #expect(huge.width.isMultiple(of: 2) && huge.height.isMultiple(of: 2))
    }

    @Test func decodesPhoneScreenLineAndEncodesNoticeFrame() throws {
        let line = try JSONDecoder().decode(
            ScreenLine.self, from: Data(#"{"phoneScreen":{"width":392,"height":852}}"#.utf8))
        #expect(line.phoneScreen == .init(width: 392, height: 852))

        let notice = ScreenFrame.notice("Fallback")
        #expect(notice.prefix(5) == Data([0, 0, 0, 23, 10]))
        #expect(String(data: notice.dropFirst(5), encoding: .utf8) == #"{"message":"Fallback"}"#)
    }

    @Test func displaySwitchCancelsPendingPhoneScreenAndIsIdempotentOnReselect() {
        var sw = ScreenDisplaySwitch()
        sw.didShow(1)
        // Selecting current physical display with no virtual pending is a no-op.
        #expect(sw.requestPhysical(1) == .noop)

        // Request Phone screen: creates 392x852.
        let spec = ScreenPhoneDisplay.Spec(width: 393, height: 852)
        #expect(sw.requestPhoneScreen(spec) == .create(.init(width: 392, height: 852), hadActiveVirtual: false))
        sw.didCreateVirtual(99)
        // Re-selecting Phone screen while pending with same clamped dimensions is idempotent.
        #expect(sw.requestPhoneScreen(.init(width: 392, height: 852)) == .noop)

        // Selecting the ALREADY-visible physical display 1 while Phone screen is pending MUST cancel & switch back!
        #expect(sw.requestPhysical(1) == .switchTo(1, tearDownVirtual: true))
        #expect(!sw.isPendingVirtual)
        #expect(sw.virtualDisplayID == nil)

        // Activate Phone screen, then verify idempotent re-selection while active, then recreate + failure recovery.
        #expect(sw.requestPhoneScreen(spec) == .create(.init(width: 392, height: 852), hadActiveVirtual: false))
        sw.didCreateVirtual(100)
        sw.didShow(100)
        #expect(sw.requestPhoneScreen(spec) == .noop)

        // Recreating with different dimensions notes hadActiveVirtual == true; failure restores last physical display 1.
        #expect(
            sw.requestPhoneScreen(.init(width: 430, height: 932))
                == .create(.init(width: 430, height: 932), hadActiveVirtual: true))
        #expect(sw.didFailVirtual() == 1)
        #expect(sw.virtualDisplayID == nil && !sw.isPendingVirtual)
    }

    @Test func deadlineCancelsSlowLookupIndependently() async throws {
        // Fast operation returns its value before the deadline.
        let fast = try await ScreenDeadline.run(seconds: 1.0) { "ready" }
        #expect(fast == "ready")

        // Cancellation-insensitive lookup (2 s DispatchQueue wait) does NOT block return past the 0.05 s deadline.
        let started = ProcessInfo.processInfo.systemUptime
        let slow: String? = try await ScreenDeadline.run(seconds: 0.05) {
            await withCheckedContinuation { cont in
                DispatchQueue.global().asyncAfter(deadline: .now() + 2.0) {
                    cont.resume(returning: "too-late")
                }
            }
        }
        let elapsed = ProcessInfo.processInfo.systemUptime - started
        #expect(slow == nil)
        #expect(elapsed < 0.5)
    }

    @Test func callbackDeadlineRecoversFromDroppedCompletionHandler() async throws {
        // Immediate completion returns its value.
        let fast: String? = try await ScreenDeadline.callback(seconds: 1.0) { finish in
            finish(.success("captured"))
        }
        #expect(fast == "captured")

        // A dropped completion block (never invoked) resolves to nil at the deadline without leaking a continuation.
        let started = ProcessInfo.processInfo.systemUptime
        let dropped: String? = try await ScreenDeadline.callback(seconds: 0.05) { _ in }
        let elapsed = ProcessInfo.processInfo.systemUptime - started
        #expect(dropped == nil)
        #expect(elapsed < 0.5)
    }
}
