import Foundation
import LifeTransport
import Synchronization
import Testing

/// The laptop on Settings > Computer: what it asks his computer for, and what it shows of the answer. Each wait is over
/// at once, up to `pauses`; the one after them lasts until the page is left.
@MainActor @Suite(.timeLimit(.minutes(1))) struct ComputerStillsTests {
    private final class Clock: Sendable {
        private let waited = Mutex<[Duration]>([])
        let pauses: Int
        init(pauses: Int) { self.pauses = pauses }
        var waits: [Duration] { waited.withLock { $0 } }
        func wait(_ time: Duration) async throws {
            let count = waited.withLock { waits in
                waits.append(time)
                return waits.count
            }
            if count > pauses { try await Task.sleep(for: .seconds(3600)) }
        }
    }

    nonisolated private static let noon = Date(timeIntervalSince1970: 1_800_000_000)
    /// Awake, open, on and a Mac: only the stills decide.
    private static let open = ComputerStills.Known(isAwake: true, isLocked: false, isOn: true, givesStills: true)

    /// The page in front until its answers are in, then left.
    private func visit(_ answers: [ComputerScreen.Still?]) async -> (ComputerStills, FakeComputer, Clock) {
        let api = FakeLife()
        api.computer.answerStills(answers)
        let clock = Clock(pauses: answers.count - 1)
        let stills = ComputerStills(wait: { try await clock.wait($0) }, now: { Self.noon })
        let page = Task { await stills.watch(api) }
        while clock.waits.count < answers.count { await Task.yield() }
        page.cancel()
        await page.value
        return (stills, api.computer, clock)
    }

    @Test func oneAtATimeAboutEveryFiveSecondsAndNothingOnceThePageIsLeft() async {
        let (stills, computer, clock) = await visit([.picture(Data([1])), .picture(Data([2])), .picture(Data([3]))])
        #expect(stills.picture == Data([3]))
        #expect(stills.before == Data([2]))
        #expect(clock.waits == [.seconds(5), .seconds(5), .seconds(5)])
        #expect(computer.mostStillsAtOnce == 1)
        for _ in 0..<50 { await Task.yield() }
        #expect(computer.stillsAsked == 3)
        // Never a view: nothing of his hands, and no stream.
        #expect(computer.viewCount == 0)
        #expect(computer.batches.isEmpty)
    }

    @Test func aPageAlreadyCoveredAsksForNothing() async {
        let api = FakeLife()
        let stills = ComputerStills()
        let page = Task { await stills.watch(api) }
        page.cancel()
        await page.value
        #expect(api.computer.stillsAsked == 0)
    }

    @Test func aFailureKeepsTheLastStillDimmedAndSlowsDown() async {
        let (stills, _, clock) = await visit([.picture(Data([1])), nil, .nothing(.failed)])
        #expect(stills.picture == Data([1]))
        #expect(stills.isOld)
        #expect(clock.waits == [.seconds(5), .seconds(15), .seconds(15)])
        stills.forget()
        #expect(stills.picture == nil)
    }

    @Test(arguments: [ComputerScreen.Ending.locked, .noDisplay, .permission])
    func whatItShowedBeforeGoesOnceItIsLockedAsleepOrNotAllowed(why: ComputerScreen.Ending) async {
        let (stills, _, clock) = await visit([.picture(Data([1])), .nothing(why)])
        #expect(stills.picture == nil)
        #expect(stills.before == nil)
        #expect(stills.why == why)
        #expect(clock.waits.last == .seconds(15))
    }

    @Test(arguments: [ComputerScreen.Ending.off, .unsupported])
    func anAnswerThatAskingCannotChangeEndsTheAsking(why: ComputerScreen.Ending) async {
        let api = FakeLife()
        api.computer.answerStills([.nothing(why)])
        let stills = ComputerStills(wait: { _ in Issue.record("asked to wait") })
        await stills.watch(api)
        #expect(stills.why == why)
        #expect(api.computer.stillsAsked == 1)
    }

    @Test func thePictureIsLiveThenSaysWhenItWasLastSeen() async {
        #expect(ComputerStills().shown(Self.open) == .first)
        let (live, _, _) = await visit([.picture(Data([1]))])
        #expect(live.shown(Self.open) == .live)
        var gone = Self.open
        (gone.isAwake, gone.isLocked, gone.isOutOfReach) = (nil, nil, true)
        #expect(live.shown(gone) == .lost(lastSeen: Self.noon), "the link dropped")
        let (failed, _, _) = await visit([.picture(Data([1])), nil])
        #expect(failed.shown(Self.open) == .lost(lastSeen: Self.noon))
        failed.forget()
        #expect(failed.shown(gone) == .lost(lastSeen: nil), "no time without a picture")
        let (never, _, _) = await visit([nil])
        #expect(never.shown(Self.open) == .lost(lastSeen: nil))
    }

    @Test(
        arguments: [
            (ComputerScreen.Ending.locked, ComputerStills.Shown.locked), (.permission, .notAllowed),
            (.noDisplay, .displayOff),
            (.off, .off), (.unsupported, .drawn), (.revoked, .drawn),
        ] as [(ComputerScreen.Ending, ComputerStills.Shown)])
    func aRefusalShowsItsReason(why: ComputerScreen.Ending, shown: ComputerStills.Shown) async {
        let api = FakeLife()
        api.computer.answerStills([.nothing(why)])
        let stills = ComputerStills(wait: { _ in throw CancellationError() })
        await stills.watch(api)
        #expect(stills.shown(Self.open) == shown)
    }

    @Test(arguments: [
        ComputerStills.Known(isAwake: true, isLocked: false, isOn: false, givesStills: true),
        ComputerStills.Known(isAwake: false, isOn: true, givesStills: true),
    ])
    func turnedOffOrAsleepItsPictureGoesForGood(gone: ComputerStills.Known) async {
        let (stills, _, _) = await visit([.picture(Data([1])), .picture(Data([2]))])
        stills.learn(gone)
        #expect(stills.picture == nil && stills.before == nil && stills.seenAt == nil)
        stills.learn(Self.open)
        #expect(stills.shown(Self.open) == .first)
    }

    @Test func aDroppedLinkKeepsThePictureWithItsTime() async {
        let (stills, _, _) = await visit([.picture(Data([1]))])
        stills.learn(ComputerStills.Known(isOutOfReach: true, isOn: true, givesStills: true))
        #expect(stills.picture == Data([1]))
    }

    @Test func whatThePageKnowsComesBeforeAnyPicture() async {
        let (stills, _, _) = await visit([.picture(Data([1]))])
        typealias Known = ComputerStills.Known
        #expect(stills.shown(Known(isAwake: false, isOn: true, givesStills: true)) == .asleep)
        #expect(stills.shown(Known(isAwake: true, isLocked: true, isOn: true, givesStills: true)) == .locked)
        #expect(stills.shown(Known(isAwake: true, isLocked: false, isOn: false, givesStills: true)) == .off)
        // Windows gives none, and its switch still says so.
        #expect(stills.shown(Known(isAwake: true, isOn: true)) == .drawn)
        #expect(stills.shown(Known(isAwake: true, isOn: false)) == .off)
        #expect(stills.shown(Known(isAwake: true)) == .drawn)
        #expect(stills.shown(Known()) == .unknown)
    }
}
