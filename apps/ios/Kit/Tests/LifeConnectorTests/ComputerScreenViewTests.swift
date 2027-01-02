import Foundation
@testable import LifeTransport
import LifeWire
import MacLink
import Security
import Synchronization
import Testing
import Wire

/// His computer in tests: each view it was asked for, and every batch it took.
final class FakeComputer: Sendable {
    private struct State {
        var views: [AsyncStream<ComputerScreen.Heard>.Continuation] = []
        var viewFailures: [MCPError?] = []
        var batches: [[String: any Sendable]] = []
        /// Answers for the next batches, one each; none left is a plain yes.
        var failures: [MCPError?] = []
        var waiters: [(Int, CheckedContinuation<Void, Never>)] = []
        var viewWaiters: [(Int, CheckedContinuation<Void, Never>)] = []
        var isHeld = false
        var held: [CheckedContinuation<Void, Never>] = []
        var closed = 0
        /// Answers for the next stills, one each; none left is the first picture again. Nil: the link dropped.
        var stills: [ComputerScreen.Still?] = []
        var stillsAsked = 0
        var stillsAtOnce = 0
        var mostStillsAtOnce = 0
        var clipboardRead: Result<ComputerScreen.ClipboardContent, MCPError> = .success(.init(kind: .empty))
        var clipboardWrites: [ComputerScreen.ClipboardWrite] = []
        var clipboardWriteError: MCPError?
        var cardWrites: [ComputerScreen.CardWrite] = []
        /// Answers for the next card writes, one each.
        var cardAnswers: [Result<Set<ComputerScreen.CardPart.Kind>, MCPError>] = []
    }
    private let state = Mutex(State())

    var batches: [[String: any Sendable]] { state.withLock { $0.batches } }
    func resetBatches() { state.withLock { $0.batches = [] } }
    func failViews(_ failures: [MCPError?]) { state.withLock { $0.viewFailures = failures } }
    var cardWrites: [ComputerScreen.CardWrite] { state.withLock { $0.cardWrites } }
    func answerCards(_ answers: [Result<Set<ComputerScreen.CardPart.Kind>, MCPError>]) {
        state.withLock { $0.cardAnswers = answers }
    }
    func fillCard(_ write: ComputerScreen.CardWrite) async throws -> Set<ComputerScreen.CardPart.Kind> {
        try state.withLock { state in
            state.cardWrites.append(write)
            return state.cardAnswers.removeFirst()
        }.get()
    }
    var clipboardWrites: [ComputerScreen.ClipboardWrite] { state.withLock { $0.clipboardWrites } }
    func setClipboardRead(_ result: Result<ComputerScreen.ClipboardContent, MCPError>) {
        state.withLock { $0.clipboardRead = result }
    }
    func setClipboardWriteError(_ error: MCPError?) { state.withLock { $0.clipboardWriteError = error } }
    func readClipboard(view _: String) async throws -> ComputerScreen.ClipboardContent {
        try state.withLock { $0.clipboardRead }.get()
    }
    func writeClipboard(_ write: ComputerScreen.ClipboardWrite) async throws {
        let error = state.withLock { state -> MCPError? in
            state.clipboardWrites.append(write)
            return state.clipboardWriteError
        }
        if let error { throw error }
    }
    var stillsAsked: Int { state.withLock { $0.stillsAsked } }
    var mostStillsAtOnce: Int { state.withLock { $0.mostStillsAtOnce } }
    func answerStills(_ stills: [ComputerScreen.Still?]) { state.withLock { $0.stills = stills } }
    func still() async throws -> ComputerScreen.Still {
        let still = state.withLock { state -> ComputerScreen.Still? in
            state.stillsAsked += 1
            state.stillsAtOnce += 1
            state.mostStillsAtOnce = max(state.mostStillsAtOnce, state.stillsAtOnce)
            return state.stills.isEmpty ? .picture(Data([1])) : state.stills.removeFirst()
        }
        await Task.yield()
        state.withLock { $0.stillsAtOnce -= 1 }
        guard let still else { throw MCPError.streamDropped }
        return still
    }
    var viewCount: Int { state.withLock { $0.views.count } }

    func view(_ hear: @escaping @Sendable (ComputerScreen.Heard) -> Void) async throws {
        let (heard, say) = AsyncStream<ComputerScreen.Heard>.makeStream()
        let (failure, ready) = state.withLock { state in
            state.views.append(say)
            let failure = state.viewFailures.isEmpty ? nil : state.viewFailures.removeFirst()
            let ready = state.viewWaiters.filter { $0.0 <= state.views.count }
            state.viewWaiters.removeAll { $0.0 <= state.views.count }
            return (failure, ready)
        }
        for (_, waiter) in ready { waiter.resume() }
        if let failure { throw failure }
        for await one in heard { hear(one) }
    }

    func take(_ batch: ComputerScreen.Batch) async throws {
        let json = try JSONSerialization.jsonObject(with: JSONEncoder().encode(batch)) as? [String: any Sendable] ?? [:]
        let (failure, ready) = state.withLock { state in
            state.batches.append(json)
            let ready = state.waiters.filter { $0.0 <= state.batches.count }
            state.waiters.removeAll { $0.0 <= state.batches.count }
            return (state.failures.isEmpty ? nil : state.failures.removeFirst(), ready)
        }
        for (_, waiter) in ready { waiter.resume() }
        await withCheckedContinuation { waiter in
            let isHeld = state.withLock { state in
                if state.isHeld { state.held.append(waiter) }
                return state.isHeld
            }
            if !isHeld { waiter.resume() }
        }
        if let failure { throw failure }
    }

    /// The newest view says `heard`; nil ends its stream with no word.
    func say(_ heard: ComputerScreen.Heard?) {
        let view = state.withLock { $0.views.last }
        if let heard { view?.yield(heard) } else { view?.finish() }
    }
    func fail(_ failures: [MCPError?]) { state.withLock { $0.failures = failures } }
    func hold(_ isHeld: Bool) {
        let held = state.withLock { state in
            state.isHeld = isHeld
            defer { if !isHeld { state.held = [] } }
            return isHeld ? [] : state.held
        }
        for waiter in held { waiter.resume() }
    }

    func took(_ count: Int) async {
        await withCheckedContinuation { waiter in
            let isThere = state.withLock { state in
                if state.batches.count < count { state.waiters.append((count, waiter)) }
                return state.batches.count >= count
            }
            if isThere { waiter.resume() }
        }
    }
    func opened(_ count: Int) async {
        await withCheckedContinuation { waiter in
            let isThere = state.withLock { state in
                if state.views.count < count { state.viewWaiters.append((count, waiter)) }
                return state.views.count >= count
            }
            if isThere { waiter.resume() }
        }
    }
}

private func frame(_ kind: UInt8, _ content: Data) -> Data {
    let length = UInt32(content.count + 1)
    return withUnsafeBytes(of: length.bigEndian) { Data($0) } + [kind] + content
}
private func shown(_ display: UInt32 = 1, canControl: Bool = true) throws -> ComputerScreen.Heard {
    var parser = ComputerScreen.Parser()
    let json = """
        {"display":\(display),"displays":[{"id":1,"name":"Built-in"},{"id":2,"name":"Desk"}],"width":1920,"height":1200,
        "canControl":\(canControl)}
        """
    return try #require(try parser.take(frame(1, Data(json.utf8))).first)
}
private func picture(_ seq: UInt32, isKey: Bool = false) -> ComputerScreen.Heard {
    var parser = ComputerScreen.Parser()
    let content = withUnsafeBytes(of: seq.bigEndian) { Data($0) } + [1, 2]
    // A made-up frame always parses.
    return (try? parser.take(frame(isKey ? 3 : 4, content)).first) ?? .ended(.failed)
}

@Test func framesAreReadHoweverTheirBytesArrive() throws {
    let bytes =
        frame(2, Data(#"{"sets":["AQI="]}"#.utf8)) + frame(3, Data([0, 0, 1, 2, 9, 8])) + frame(9, Data([1]))
        + frame(5, Data(#"{"why":"no-display"}"#.utf8)) + frame(5, Data(#"{"why":"a later word"}"#.utf8))
    for size in [1, 3, 7, bytes.count] {
        var parser = ComputerScreen.Parser()
        var heard: [ComputerScreen.Heard] = []
        for start in stride(from: 0, to: bytes.count, by: size) {
            heard += try parser.take(Data(bytes[start..<min(start + size, bytes.count)]))
        }
        #expect(heard.count == 4)
        #expect(heard.first == .format([Data([1, 2])]))
        guard case .picture(let picture) = heard[1] else { Issue.record("no picture"); return }
        #expect((picture.seq, picture.isKey, picture.data) == (258, true, Data([9, 8])))
        #expect(Array(heard.suffix(2)) == [.ended(.noDisplay), .ended(.failed)])
    }
    var parser = ComputerScreen.Parser()
    #expect(throws: MCPError.self) { try parser.take(Data([255, 255, 255, 255, 1])) }
}

@Test func afterAFlushOnlyAWholePictureIsDrawn() {
    var order = ComputerScreen.PictureOrder()
    let pictures = [(true, false), (false, false), (false, true), (false, false), (true, false), (false, false)]
    let steps = pictures.map { isKey, wasFlushed in order.step(isKey: isKey, wasFlushed: wasFlushed) }
    #expect(steps == [.draw, .draw, .askWhole, .skip, .draw, .draw])
    // A whole one needs nothing before it.
    let whole = order.step(isKey: true, wasFlushed: true)
    #expect(whole == .draw)
    order.lost()
    let afterLost = order.step(isKey: false, wasFlushed: false)
    #expect(afterLost == .skip)
}

/// A made-up Keychain that answers every read with `status` and holds nothing.
private struct EmptyKeychain: SavedLoginItems {
    let status: OSStatus
    func add(_: [String: Any]) -> OSStatus { errSecParam }
    func update(_: [String: Any], with _: [String: Any]) -> OSStatus { errSecParam }
    func delete(_: [String: Any]) -> OSStatus { errSecParam }
    func copyMatching(_: [String: Any]) -> (OSStatus, AnyObject?) { (status, nil) }
}

/// One view of a made-up computer, its waits over at once.
@MainActor private struct Look {
    let api = FakeLife()
    let view: ComputerScreenView
    var computer: FakeComputer { api.computer }

    init() {
        view = ComputerScreenView(api: api) { _ in await Task.yield() }
        view.draw = { _ in true }
    }

    /// Opened, its first screen metadata shown, and its first picture drawn.
    func live(_ heard: ComputerScreen.Heard? = nil) async throws {
        view.open()
        await computer.opened(1)
        computer.say(.opened("view-1"))
        computer.say(try heard ?? shown())
        await until { view.screen != nil }
        #expect(view.phase == .connecting)
        computer.say(picture(0, isKey: true))
        await until { view.phase == .live }
        await computer.took(1)
        computer.resetBatches()
    }
    func until(_ isDone: () -> Bool) async { while !isDone() { await Task.yield() } }
}

@MainActor @Suite(.timeLimit(.minutes(1))) struct ComputerScreenViewTests {
    @Test func hisHandsGoInNumberedBatchesOneAtATimeAndMovesGather() async throws {
        let look = Look()
        try await look.live()
        look.computer.hold(true)
        look.view.act([.button(.left, isDown: true, 0.1, 0.1)])
        await look.computer.took(1)
        for step in 2...9 { look.view.act([.move(Double(step) / 10, 0.5)]) }
        look.view.act([.button(.left, isDown: false, 0.9, 0.5), .scroll(1, 2, 0, 0), .scroll(3, 4, 0, 0)])
        look.computer.hold(false)
        await look.computer.took(2)
        let batches = look.computer.batches
        #expect(batches.map { $0["batch"] as? Int } == [2, 3])
        #expect(batches.allSatisfy { $0["view"] as? String == "view-1" && $0["display"] as? Int == 1 })
        let second = try #require(batches[1]["inputs"] as? [[String: any Sendable]])
        #expect(second.map { $0["kind"] as? String } == ["move", "button", "scroll"])
        #expect(second[0]["x"] as? Double == 0.9)
        #expect((second[2]["dx"] as? Int, second[2]["dy"] as? Int) == (4, 6))
    }

    @Test func aLostAnswerIsAskedAgainAsTheSameBatch() async throws {
        let look = Look()
        try await look.live()
        look.computer.fail([.unreachable, .streamDropped, nil])
        look.view.act([.key("return")])
        await look.computer.took(3)
        #expect(look.computer.batches.map { $0["batch"] as? Int } == [2, 2, 2])
        #expect(look.view.phase == .live)
    }

    @Test func aLinkThatStaysDeadEndsTheView() async throws {
        let look = Look()
        try await look.live()
        look.computer.fail([.unreachable, .unreachable, .unreachable])
        look.view.act([.key("return")])
        await look.until { look.view.phase != .live }
        #expect(look.view.phase == .lost(MCPError.unreachable.reason))
    }

    @Test func staysConnectingAfterScreenMetadataUntilFirstPictureIsDrawn() async throws {
        let look = Look()
        look.view.draw = { if case .picture(let picture) = $0 { picture.isKey } else { true } }
        look.view.open()
        await look.computer.opened(1)
        look.computer.say(.opened("view-1"))
        look.computer.say(try shown())
        await look.until { look.view.screen != nil }
        #expect(look.view.phase == .connecting)
        // A non-keyframe that cannot be drawn keeps the view calmly in `.connecting` while asking for a keyframe.
        look.computer.say(picture(1, isKey: false))
        await look.computer.took(1)
        #expect(look.view.phase == .connecting)
        #expect(look.computer.batches[0]["refresh"] as? Bool == true)
        // Only once a frame actually draws does it transition to `.live`.
        look.computer.say(picture(2, isKey: true))
        await look.until { look.view.phase == .live }
        #expect(look.view.phase == .live)
    }

    @Test func transientStartupFailureRetriesSilentlyBeforeShowingError() async throws {
        let look = Look()
        look.view.open()
        await look.computer.opened(1)
        look.computer.say(.ended(.failed))
        await look.computer.opened(2)
        #expect(look.view.phase == .connecting)
        look.computer.say(.opened("view-2"))
        look.computer.say(try shown())
        await look.until { look.view.screen != nil }
        #expect(look.view.phase == .connecting)
        look.computer.say(picture(1, isKey: true))
        await look.until { look.view.phase == .live }
        #expect(look.view.phase == .live)
    }

    @Test func transientPreFrameTransportDropRetriesSilentlyBeforeShowingLost() async throws {
        let look = Look()
        look.computer.failViews([.unreachable, nil, nil])
        look.view.open()
        await look.computer.opened(2)
        #expect(look.view.phase == .connecting)
        // Silent stream EOF before the first frame also retries while staying in `.connecting`.
        look.computer.say(nil)
        await look.computer.opened(3)
        #expect(look.view.phase == .connecting)
        look.computer.say(.opened("view-3"))
        look.computer.say(try shown())
        look.computer.say(picture(1, isKey: true))
        await look.until { look.view.phase == .live }
        #expect(look.view.phase == .live)
    }

    @Test func repeatedPreFrameTransportDropEndsInLostOnceRetriesExhaust() async throws {
        let look = Look()
        look.computer.failViews([.streamDropped, .streamDropped, .streamDropped])
        look.view.open()
        await look.computer.opened(3)
        await look.until { look.view.phase == .lost(MCPError.streamDropped.reason) }
        #expect(look.view.phase == .lost(MCPError.streamDropped.reason))
    }

    @Test func terminalPreFrameTransportErrorDoesNotRetry() async throws {
        let look = Look()
        look.computer.failViews([.offline])
        look.view.open()
        await look.until { look.view.phase == .lost(MCPError.offline.reason) }
        #expect(look.computer.viewCount == 1)
    }

    @Test(
        arguments: [(.notPaired, .ended(.revoked)), (.unknownPhone, .unknownPhone)]
            as [(MCPError, ComputerScreenView.Phase)])
    func aRefusedPairingIsSaidAsOneAndOpensAgainOnlyOnHisTap(
        error: MCPError, phase: ComputerScreenView.Phase
    ) async throws {
        let look = Look()
        look.computer.failViews([error])
        look.view.open()
        await look.until { look.view.phase != .connecting }
        #expect(look.view.phase == phase)
        #expect(look.computer.viewCount == 1)
        // His way back: nothing of the view before is left.
        look.view.open()
        #expect(look.view.phase == .connecting)
        await look.computer.opened(2)
        #expect(look.computer.batches.isEmpty)
    }

    @Test func aPairingRefusedWhileHeUsesItIsSaidAsOne() async throws {
        let look = Look()
        try await look.live()
        look.computer.fail([.unknownPhone, .unknownPhone, .unknownPhone])
        look.view.act([.key("return")])
        await look.until { look.view.phase != .live }
        #expect(look.view.phase == .unknownPhone)
    }

    @Test(arguments: [
        ("needed", true), ("broken", true), ("waiting", true), ("done", false), ("unknown", false), ("newer", false),
    ])
    func accessibilityIsOfferedOnlyWhileTheComputerSaysItIsToDo(status: String, isOffered: Bool) throws {
        func view(_ id: String) throws -> SettingsView {
            let step = #"{"id":"\#(id)","label":"A","section":"host","status":"\#(status)","canOpen":false}"#
            return try JSONDecoder.json().decode(
                SettingsView.self, from: Data(#"{"sections":[],"settings":[],"macSteps":[\#(step)]}"#.utf8))
        }
        #expect(try (view("permission:accessibility").accessibilityStepToDo != nil) == isOffered)
        #expect(try view("computer_screen").accessibilityStepToDo == nil)
    }

    @Test func repeatedStartupFailureEndsInFailedOnceRetriesExhaust() async throws {
        let look = Look()
        look.view.open()
        for attempt in 1...3 {
            await look.computer.opened(attempt)
            look.computer.say(.ended(.failed))
        }
        await look.until { look.view.phase == .ended(.failed) }
        #expect(look.view.phase == .ended(.failed))
    }

    @Test func eachPictureDrawnIsAcknowledgedAndOneThatCannotBeAsksForAWholeOne() async throws {
        let look = Look()
        look.view.draw = { if case .picture(let picture) = $0 { picture.isKey } else { true } }
        try await look.live()
        look.computer.say(picture(7, isKey: true))
        await look.computer.took(1)
        #expect(look.computer.batches[0]["ack"] as? Int == 7)
        #expect(look.computer.batches[0]["refresh"] == nil)
        look.computer.say(picture(8))
        await look.computer.took(2)
        #expect(look.computer.batches[1]["ack"] as? Int == 8)
        #expect(look.computer.batches[1]["refresh"] as? Bool == true)
    }

    @Test func aViewOpensAgainByItselfOnlyWhenHisTokenRanOut() async throws {
        let look = Look()
        try await look.live()
        look.computer.say(picture(1, isKey: true))
        look.computer.say(.ended(.expired))
        await look.computer.opened(2)
        #expect(look.view.phase == .connecting)
        look.computer.say(.opened("view-2"))
        look.computer.say(try shown())
        look.computer.say(picture(2, isKey: true))
        await look.until { look.view.phase == .live }
        for why in [ComputerScreen.Ending.stopped, .another, .locked, .revoked] {
            look.computer.say(.ended(why))
            await look.until { look.view.phase != .live }
            #expect(look.view.phase == .ended(why))
            let count = look.computer.viewCount
            look.view.open()
            await look.computer.opened(count + 1)
            look.computer.say(.opened("again"))
            look.computer.say(try shown())
            look.computer.say(picture(3, isKey: true))
            await look.until { look.view.phase == .live }
        }
    }

    @Test func aStreamThatStopsWithNoWordIsLost() async throws {
        let look = Look()
        try await look.live()
        look.computer.say(nil)
        await look.until { look.view.phase != .live }
        #expect(look.view.phase == .lost("The connection to your computer dropped."))
    }

    @Test func closingTellsTheComputerEvenBehindABatchStillOnItsWay() async throws {
        let look = Look()
        try await look.live()
        look.computer.hold(true)
        look.view.act([.button(.left, isDown: true, 0, 0)])
        await look.computer.took(1)
        async let closed: Void = look.view.close()
        await look.computer.took(2)
        look.computer.hold(false)
        await closed
        #expect(look.computer.batches[1]["end"] as? Bool == true)
        #expect(look.view.phase == .ended(.closed))
        look.view.act([.key("return")])
        #expect(look.computer.batches.count == 2)
    }

    @Test func withoutAccessibilityHisHandsSendNothing() async throws {
        let look = Look()
        try await look.live(try shown(canControl: false))
        look.view.act([.move(0.5, 0.5)])
        look.computer.say(picture(1, isKey: true))
        await look.computer.took(1)
        #expect(look.computer.batches[0]["inputs"] == nil)
        // Allowed since: opened again, nothing he tried before is done.
        look.view.open()
        await look.computer.opened(2)
        look.computer.say(.opened("view-2"))
        look.computer.say(try shown())
        look.computer.say(picture(2, isKey: true))
        await look.until { look.view.phase == .live }
        await look.computer.took(2)
        #expect(look.view.screen?.canControl == true)
        #expect(look.computer.batches.allSatisfy { $0["inputs"] == nil })
    }

    @Test func aWindowsComputerSaysWhatItKeepsFromHisHands() async throws {
        var parser = ComputerScreen.Parser()
        let windows = #"{"canControl":true,"display":7,"displays":[],"height":1080,"system":"windows","width":1920}"#
        let heard = try parser.take(
            frame(1, Data(windows.utf8)) + frame(6, Data(#"{"isOutOfReach":true}"#.utf8)))
        let look = Look()
        try await look.live(heard[0])
        #expect(look.view.screen?.isWindows == true)
        #expect(!look.view.isOutOfReach)
        look.computer.say(heard[1])
        await look.until { look.view.isOutOfReach }
        // Each new screen says it again.
        look.computer.say(try shown())
        await look.until { !look.view.isOutOfReach }
        #expect(look.view.screen?.isWindows == false)
    }

    @Test func anotherDisplayIsAskedForByName() async throws {
        let look = Look()
        try await look.live()
        look.view.show(display: 2)
        await look.computer.took(1)
        #expect(look.computer.batches[0]["showDisplay"] as? Int == 2)
        look.computer.say(try shown(2))
        await look.until { look.view.screen?.display == 2 }
        look.view.act([.move(0.5, 0.5)])
        await look.computer.took(2)
        #expect(look.computer.batches[1]["display"] as? Int == 2)
    }

    @Test func aButtonLetGoIsSentEvenWhenTheScreenChangesFirst() async throws {
        let look = Look()
        try await look.live()
        look.computer.hold(true)
        look.view.act([.button(.left, isDown: true, 0.1, 0.1)])
        await look.computer.took(1)
        look.view.act([
            .move(0.5, 0.5), .button(.left, isDown: false, 0.5, 0.5), .button(.right, isDown: true, 0, 0),
        ])
        look.computer.say(try shown(2))
        await look.until { look.view.screen?.display == 2 }
        look.computer.hold(false)
        await look.computer.took(2)
        #expect(look.computer.batches[1]["display"] as? Int == 2)
        let inputs = try #require(look.computer.batches[1]["inputs"] as? [[String: any Sendable]])
        #expect(inputs.count == 1)
        #expect(inputs[0]["button"] as? String == "left")
        #expect(inputs[0]["isDown"] as? Bool == false)
    }

    /// The server takes one UTF-16 unit as a key, and ends the view on anything else.
    @Test(arguments: [("C", "c"), ("é", "é"), ("hello", nil), ("👍", nil), ("İ", nil)] as [(String, String?)])
    func onlyOneKeyWithAModifierIsAShortcut(typed: String, key: String?) async throws {
        let look = Look()
        try await look.live()
        look.view.type(typed, holding: [.command])
        await look.computer.took(1)
        let input = try #require((look.computer.batches[0]["inputs"] as? [[String: any Sendable]])?.first)
        #expect(input["kind"] as? String == (key == nil ? "text" : "key"))
        #expect(input["key"] as? String == key)
        #expect(input["text"] as? String == (key == nil ? typed : nil))
        #expect((input["modifiers"] as? [String]) == (key == nil ? nil : ["command"]))
    }

    @Test func aLongPasteGoesInPiecesTheServerTakes() async throws {
        let look = Look()
        try await look.live()
        let words = String(repeating: "👩‍👩‍👧‍👦a", count: 1500)
        look.view.type(words)
        var typed = ""
        var seen = 0
        while typed.utf16.count < words.utf16.count {
            await look.computer.took(seen + 1)
            let batch = look.computer.batches[seen]
            #expect(try JSONSerialization.data(withJSONObject: batch).count < 64 * 1024)
            for input in try #require(batch["inputs"] as? [[String: any Sendable]]) {
                let text = try #require(input["text"] as? String)
                #expect(text.utf16.count <= 2000)
                typed += text
            }
            seen += 1
        }
        #expect(typed == words)
    }

    @Test func clipboardPreviewFrameUpdatesLiveAndNeverBreaksStream() async throws {
        var parser = ComputerScreen.Parser()
        let heard = try parser.take(frame(8, Data(#"{"kind":"text","preview":"hello world"}"#.utf8)))
        #expect(heard == [.clipboard(.init(kind: .text, preview: "hello world"))])

        let look = Look()
        try await look.live()
        look.computer.say(.clipboard(.init(kind: .image)))
        await look.until { look.view.clipboardPreview == .init(kind: .image) }
        #expect(look.view.phase == .live)
    }

    @Test func pasteToComputerWritesAndTriggersPlatformShortcutOrCopiesOnlyInLookOnly() async throws {
        // Mac with canControl == true: writes clipboard and sends Cmd+V.
        let mac = Look()
        try await mac.live()
        let macOutcome = await mac.view.pasteToComputer("hello mac")
        #expect(macOutcome == .pasted)
        #expect(mac.computer.clipboardWrites == [.init(view: "view-1", text: "hello mac")])
        await mac.computer.took(1)
        let macInput = try #require((mac.computer.batches[0]["inputs"] as? [[String: any Sendable]])?.first)
        #expect(macInput["kind"] as? String == "key")
        #expect(macInput["key"] as? String == "v")
        #expect(macInput["modifiers"] as? [String] == ["command"])

        // Windows with canControl == true: writes clipboard and sends Ctrl+V.
        var parser = ComputerScreen.Parser()
        let windowsScreen = try #require(
            try parser.take(
                frame(
                    1,
                    Data(
                        #"{"canControl":true,"display":7,"displays":[],"height":1080,"system":"windows","width":1920}"#
                            .utf8))
            ).first)
        let win = Look()
        try await win.live(windowsScreen)
        let winOutcome = await win.view.pasteToComputer("hello win")
        #expect(winOutcome == .pasted)
        await win.computer.took(1)
        let winInput = try #require((win.computer.batches[0]["inputs"] as? [[String: any Sendable]])?.first)
        #expect(winInput["key"] as? String == "v")
        #expect(winInput["modifiers"] as? [String] == ["control"])

        // Look-only mode (canControl == false): writes clipboard, sends NO keystroke.
        let lookOnly = Look()
        try await lookOnly.live(try shown(canControl: false))
        let lookOutcome = await lookOnly.view.pasteToComputer("copy only")
        #expect(lookOutcome == .copiedOnly)
        #expect(lookOnly.computer.clipboardWrites == [.init(view: "view-1", text: "copy only")])
        #expect(lookOnly.computer.batches.isEmpty)

        // Rejected locally: empty or > 64 KB UTF-8 sends nothing.
        #expect(await lookOnly.view.pasteToComputer("") == .empty)
        #expect(await lookOnly.view.pasteToComputer(String(repeating: "a", count: 65_537)) == .tooLarge)
        #expect(lookOnly.computer.clipboardWrites.count == 1)
    }

    @Test func copyFromComputerHandlesTextEmptyImageTooLargeAndErrorsWithoutBreakingStream() async throws {
        let look = Look()
        try await look.live()

        look.computer.setClipboardRead(.success(.init(kind: .text, preview: "hi", text: "hi")))
        #expect(await look.view.copyFromComputer() == .text("hi"))
        #expect(look.view.clipboardPreview == .init(kind: .text, preview: "hi"))

        look.computer.setClipboardRead(.success(.init(kind: .empty)))
        #expect(await look.view.copyFromComputer() == .empty)

        look.computer.setClipboardRead(.success(.init(kind: .image)))
        #expect(await look.view.copyFromComputer() == .image)

        look.computer.setClipboardRead(.success(.init(kind: .tooLarge)))
        #expect(await look.view.copyFromComputer() == .tooLarge)

        look.computer.setClipboardRead(.failure(.refused("Your computer is locked.")))
        #expect(await look.view.copyFromComputer() == .failed("Your computer is locked."))
        // Clipboard errors never end the live video stream.
        #expect(look.view.phase == .live)
    }

    @Test func fillsACardOnlyWhereAPageIsInHisHands() async throws {
        let look = Look()
        #expect(await look.view.fillCard([], isTapped: false) != .filled([]))
        try await look.live()
        #expect(!look.view.canFillCard)
        look.computer.say(.fillsCard)
        await look.until { look.view.canFillCard }
        look.computer.answerCards([.success([.number]), .failure(.refused("Your computer is locked."))])
        let number = ComputerScreen.CardPart(part: .number, value: "4242424242424242")
        #expect(await look.view.fillCard([number], isTapped: true) == .filled([.number]))
        #expect(look.computer.cardWrites == [.init(view: "view-1", parts: [number], isTapped: true)])
        #expect(await look.view.fillCard([number], isTapped: false) == .failed("Your computer is locked."))
        #expect(look.view.phase == .live)
        await look.view.close()
        #expect(!look.view.canFillCard)
    }

    /// An older computer's answer leads to Updates and is asked once; any other failure never names a version.
    @Test func onlyAProvenOlderComputerEndsInUpdates() async {
        let old = "Update Life on your computer to see it from here."
        for (error, phase) in [
            (MCPError.needsUpdate(old), ComputerScreenView.Phase.needsUpdate(old)),
            (.failed(old), .lost(old)), (.refused(old), .lost(old)),
        ] {
            let look = Look()
            look.computer.failViews([error, error])
            look.view.open()
            await look.until { look.view.phase != .connecting }
            #expect(look.view.phase == phase)
            #expect(look.computer.viewCount == 1)
            look.view.open()
            await look.until { look.view.phase != .connecting }
            #expect(look.computer.viewCount == 2, "only his tap asks again")
        }
    }

    @Test func clipboardAndCardKeepTheWayToUpdatesOnlyWhileItIsProven() async throws {
        let look = Look()
        try await look.live()
        let number = ComputerScreen.CardPart(part: .number, value: "4242424242424242")

        look.computer.setClipboardRead(.failure(.needsUpdate("old clipboard")))
        #expect(await look.view.copyFromComputer() == .needsUpdate)
        #expect(look.view.updateNeeded == "old clipboard")
        look.computer.setClipboardWriteError(.needsUpdate("old clipboard"))
        #expect(await look.view.pasteToComputer("hello") == .needsUpdate)
        #expect(look.computer.clipboardWrites.count == 1 && look.computer.batches.allSatisfy { $0["inputs"] == nil })

        // Another failure says nothing of the version, and an uncertain one stays what it was.
        look.computer.setClipboardWriteError(.timedOut)
        #expect(await look.view.pasteToComputer("hello") == .failed(MCPError.timedOut.reason))
        #expect(look.view.updateNeeded == nil)

        look.computer.answerCards([.failure(.needsUpdate("old card")), .success([.number])])
        #expect(await look.view.fillCard([number], isTapped: false) == .needsUpdate)
        #expect(look.view.updateNeeded == "old card" && look.computer.cardWrites.count == 1)
        #expect(look.view.phase == .live)
        #expect(await look.view.fillCard([number], isTapped: false) == .filled([.number]))
        #expect(look.view.updateNeeded == nil)

        #expect(await look.view.copyFromComputer() == .needsUpdate)
        await look.view.close()
        #expect(look.view.updateNeeded == nil)
    }

    /// Toasts are not drawn under the viewer, so what went wrong stands in it, and nothing is tried again by itself.
    @Test func cardsThatCannotBeReadAreSaidInTheViewerAndNeverTakenForNone() async throws {
        let look = Look()
        try await look.live()
        let unreadable = SavedCards(items: EmptyKeychain(status: errSecInteractionNotAllowed))
        let none = SavedCards(items: EmptyKeychain(status: errSecItemNotFound))

        #expect(look.view.read(unreadable) == nil)
        let first = try #require(look.view.problem)
        #expect(first.message == "Couldn’t read your saved cards. Try again.")
        // The same words again are news again.
        #expect(look.view.read(unreadable) == nil)
        #expect(look.view.problem?.message == first.message && look.view.problem?.id != first.id)
        #expect(look.view.read(none) == [])
        #expect(look.view.problem == nil)
        #expect(look.computer.cardWrites.isEmpty && look.view.phase == .live)
    }

    @Test func onlyOneNoteStandsAndItGoesWithTheScreen() async throws {
        let look = Look()
        try await look.live()
        look.view.say("iPhone clipboard is empty")
        look.computer.setClipboardRead(.failure(.needsUpdate("old clipboard")))
        #expect(await look.view.copyFromComputer() == .needsUpdate)
        #expect(look.view.problem == nil && look.view.updateNeeded == "old clipboard")
        look.view.say("iPhone clipboard is empty")
        #expect(look.view.problem?.message == "iPhone clipboard is empty" && look.view.updateNeeded == nil)
        await look.view.close()
        #expect(look.view.problem == nil)
        // An answer that lands after he left says nothing over the next screen.
        look.view.say("Your computer is locked.")
        #expect(look.view.problem == nil)
    }

    @Test func readComputerClipboardSendsViewAsQueryItemOnActualURLRequest() async throws {
        let host = newHost()
        let urlSession = Stub.session(host: host) { _ in .json("{}") }
        let life = LifeSession(
            store: MemoryStore(credentials(host: host, access: "access-1")),
            oauth: LifeOAuth(session: urlSession, now: { epoch }), now: { epoch })
        let mcp = MCPClient(session: life, urlSession: urlSession)
        let seen = Mutex<URLRequest?>(nil)
        let content = try await mcp.readComputerClipboard(view: "view-1/a?b=c") { request, _ in
            seen.withLock { $0 = request }
            let url = try #require(request.url)
            let response = try #require(
                HTTPURLResponse(url: url, statusCode: 200, httpVersion: nil, headerFields: nil))
            return (Data(#"{"kind":"text","preview":"hello","text":"hello"}"#.utf8), response)
        }
        #expect(content == .init(kind: .text, preview: "hello", text: "hello"))
        let request = try #require(seen.withLock { $0 })
        #expect(request.httpMethod == "GET")
        let url = try #require(request.url)
        let parts = try #require(URLComponents(url: url, resolvingAgainstBaseURL: false))
        #expect(parts.path == "/computer-screen/clipboard")
        #expect(parts.queryItems == [URLQueryItem(name: "view", value: "view-1/a?b=c")])
    }

    /// Only a missing route proves the computer older: a refusal or a failure there says nothing of its version.
    @Test func onlyAMissingScreenRouteNeedsAnUpdate() async throws {
        let host = newHost()
        let urlSession = Stub.session(host: host) { _ in .json("{}") }
        let life = LifeSession(
            store: MemoryStore(credentials(host: host, access: "access-1")),
            oauth: LifeOAuth(session: urlSession, now: { epoch }), now: { epoch })
        let mcp = MCPClient(session: life, urlSession: urlSession)
        for (status, isOlder) in [(403, false), (404, true), (500, false)] {
            do {
                _ = try await mcp.readComputerClipboard(view: "view-1") { request, _ in
                    let url = try #require(request.url)
                    let response = try #require(
                        HTTPURLResponse(url: url, statusCode: status, httpVersion: nil, headerFields: nil))
                    return (Data(), response)
                }
                Issue.record("\(status) answered")
            } catch {
                let needsUpdate = if case .needsUpdate = MCPError.of(error) { true } else { false }
                #expect(needsUpdate == isOlder, "\(status)")
            }
        }
    }

    @Test func phoneScreenClampsDimensionsSwitchesAndSurfacesFallbackNotice() async throws {
        // Clamping: portrait preserved, landscape normalized, tiny/huge clamped to even bounds.
        #expect(ComputerScreen.PhoneScreen.clamped(width: 393, height: 852) == .init(width: 392, height: 852))
        #expect(ComputerScreen.PhoneScreen.clamped(width: 852, height: 393) == .init(width: 392, height: 852))
        let tiny = ComputerScreen.PhoneScreen.clamped(width: 100, height: 200)
        #expect(
            tiny.width >= 360 && tiny.height >= 640 && tiny.width.isMultiple(of: 2) && tiny.height.isMultiple(of: 2))
        let huge = ComputerScreen.PhoneScreen.clamped(width: 2000, height: 4000)
        #expect(
            huge.width <= 720 && huge.height <= 1440 && huge.width.isMultiple(of: 2) && huge.height.isMultiple(of: 2))

        // Mac with supportsPhoneScreen == true: switches to phone screen, then back to physical display.
        var parser = ComputerScreen.Parser()
        let macJson =
            #"{"canControl":true,"display":1,"displays":[{"id":1,"name":"Built-in"}],"height":1200,"isPhoneScreen":false,"supportsPhoneScreen":true,"width":1920}"#
        let macScreen = try #require(try parser.take(frame(1, Data(macJson.utf8))).first)
        let mac = Look()
        try await mac.live(macScreen)
        #expect(mac.view.screen?.supportsPhoneScreen == true)
        #expect(mac.view.screen?.isPhoneScreen == false)

        mac.view.showPhoneScreen(width: 393, height: 852)
        await mac.computer.took(1)
        let phoneSpec = try #require(mac.computer.batches[0]["phoneScreen"] as? [String: any Sendable])
        #expect(phoneSpec["width"] as? Int == 392)
        #expect(phoneSpec["height"] as? Int == 852)

        // Mac reports active phone screen, then user switches back to physical display 1.
        let activeJson =
            #"{"canControl":true,"display":99,"displays":[{"id":1,"name":"Built-in"}],"height":1704,"isPhoneScreen":true,"supportsPhoneScreen":true,"width":784}"#
        let activeScreen = try #require(try parser.take(frame(1, Data(activeJson.utf8))).first)
        mac.computer.say(activeScreen)
        await mac.until { mac.view.screen?.isPhoneScreen == true }
        mac.view.show(display: 1)
        await mac.computer.took(2)
        #expect(mac.computer.batches[1]["showDisplay"] as? Int == 1)

        // Fallback notice frame (kind 10) updates notice without ending the live stream.
        let noticeHeard = try #require(
            try parser.take(frame(10, Data(#"{"message":"Couldn’t create a phone-shaped screen."}"#.utf8))).first)
        mac.computer.say(noticeHeard)
        await mac.until { mac.view.notice?.message == "Couldn’t create a phone-shaped screen." }
        #expect(mac.view.phase == .live)

        // Windows (supportsPhoneScreen omitted / false): showPhoneScreen sends nothing.
        let winJson = #"{"canControl":true,"display":7,"displays":[],"height":1080,"system":"windows","width":1920}"#
        let winScreen = try #require(try parser.take(frame(1, Data(winJson.utf8))).first)
        let win = Look()
        try await win.live(winScreen)
        #expect(win.view.screen?.supportsPhoneScreen == false)
        win.view.showPhoneScreen(width: 393, height: 852)
        await Task.yield()
        #expect(win.computer.batches.isEmpty)
    }

    @Test func selectingCurrentPhysicalDisplayCancelsPendingPhoneScreen() async throws {
        var parser = ComputerScreen.Parser()
        let macJson =
            #"{"canControl":true,"display":1,"displays":[{"id":1,"name":"Built-in"}],"height":1200,"isPhoneScreen":false,"supportsPhoneScreen":true,"width":1920}"#
        let macScreen = try #require(try parser.take(frame(1, Data(macJson.utf8))).first)
        let mac = Look()
        try await mac.live(macScreen)

        // Request Phone screen, then immediately tap the currently visible physical display 1 before Phone screen arrives.
        mac.view.showPhoneScreen(width: 393, height: 852)
        await mac.computer.took(1)
        #expect(mac.computer.batches[0]["phoneScreen"] != nil)

        // Repeated Phone screen tap with same dimensions while pending is idempotent.
        mac.view.showPhoneScreen(width: 393, height: 852)
        await Task.yield()
        #expect(mac.computer.batches.count == 1)

        // Selecting physical display 1 (even though screen.display is still 1) MUST send showDisplay: 1 to cancel!
        mac.view.show(display: 1)
        await mac.computer.took(2)
        #expect(mac.computer.batches[1]["showDisplay"] as? Int == 1)
    }
}
