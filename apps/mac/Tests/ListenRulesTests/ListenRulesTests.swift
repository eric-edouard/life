import Foundation
import ListenRules
import Testing

@Suite struct ListenRulesTests {
    private static let own: Int32 = 1
    private static func use(_ process: Int32, _ microphone: Bool, _ speakers: Bool) -> CallGate.AudioUse {
        .init(process: process, hasMicrophone: microphone, hasSpeakers: speakers)
    }

    @Test func filmMusicDictationAndTheListenerAreNoCall() {
        var gate = CallGate()
        for second in 0..<120 {
            gate.see(
                [Self.use(2, false, true), Self.use(3, true, false), Self.use(Self.own, true, true)], own: Self.own,
                at: Double(second))
            #expect(!gate.isCall)
        }
    }

    @Test func aCallStartsOnceBothAreHeldAndEndsAfterItsPause() {
        var gate = CallGate()
        gate.see([Self.use(2, true, true)], own: Self.own, at: 0)
        #expect(!gate.isCall)
        // A beep: gone before a second.
        gate.see([], own: Self.own, at: 0.5)
        gate.see([Self.use(2, true, true)], own: Self.own, at: 1)
        #expect(!gate.isCall)
        gate.see([Self.use(2, true, true)], own: Self.own, at: 2)
        #expect(gate.isCall)
        // Muted a moment, then back.
        gate.see([Self.use(2, false, true)], own: Self.own, at: 15)
        #expect(gate.isCall)
        gate.see([Self.use(2, true, true)], own: Self.own, at: 16)
        // Hung up, a film in the same app: over once the pause has passed.
        gate.see([Self.use(2, false, true)], own: Self.own, at: 35)
        #expect(gate.isCall)
        gate.see([Self.use(2, false, true)], own: Self.own, at: 36)
        #expect(!gate.isCall)
    }

    @Test func onlyASleepSinceTheLastLookStartsTheCaptureAgain() {
        var watch = SleepWatch()
        #expect(!watch.sleptSinceLast(asleep: .seconds(40)))
        #expect(!watch.sleptSinceLast(asleep: .seconds(40)))
        #expect(watch.sleptSinceLast(asleep: .seconds(3640)))
        #expect(!watch.sleptSinceLast(asleep: .seconds(3640)))
    }

    @Test func bothSidesAreOneTrackPlacedByWhenTheyWereHeard() {
        var mixer = CallMixer(start: 100)
        mixer.add([Float](repeating: 0.25, count: 640), from: .computer, at: 100)
        #expect(mixer.take(now: 100.04).isEmpty)
        // The microphone opens 20 ms later, and its clock is a sample off.
        mixer.add([Float](repeating: 0.5, count: 320), from: .microphone, at: 100.02 + 1.0 / 16_000)
        let mixed = mixer.take(now: 100.04)
        #expect(mixed.count == 640)
        #expect(mixed.prefix(320).allSatisfy { $0 == 0.25 })
        #expect(mixed.suffix(300).allSatisfy { $0 == 0.75 })
    }

    @Test func aSilentSideNeverHoldsTheOtherAndNothingIsHeardTwice() {
        var mixer = CallMixer(start: 0)
        mixer.add([Float](repeating: 0.5, count: 16_000), from: .microphone, at: 0)
        #expect(mixer.take(now: 1).count == 8000)
        // The same buffer again, and a loud pair: cut to what is new, never past full scale.
        mixer.add([Float](repeating: 0.5, count: 16_000), from: .microphone, at: 0)
        mixer.add([Float](repeating: 0.9, count: 8000), from: .computer, at: 0.5)
        let rest = mixer.take(now: 1)
        #expect(rest.count == 8000)
        #expect(rest.allSatisfy { $0 == 1 })
        #expect(mixer.finish().isEmpty)
        mixer.add([0.5], from: .computer, at: 1)
        #expect(mixer.finish().count == 320)
    }

    @Test func pagesFollowEachOtherInTimeAsLifeReadsThem() {
        var pages = CallPages(startMs: 1_766_199_600_140)
        let packet = Data([72, 7])
        var full: Data?
        for _ in 0..<CallPages.packetsPerPage { full = pages.add(packet) }
        // 4 bytes of length, the kind, 8 of time, then 50 packets of 2 bytes after 2 of length each.
        #expect(full?.count == 13 + 200)
        let opening: [UInt8] = [0, 0, 0, 209, 1, 0, 0, 1, 0x9B, 0x39, 0xB3, 0x24, 0x0C, 0, 2, 72, 7]
        #expect(full.map { Array($0.prefix(17)) } == opening)
        #expect(pages.finish() == nil)
        #expect(pages.add(packet) == nil)
        #expect(pages.finish() == ListenFrame.page(startMs: 1_766_199_601_140, packets: [packet]))
        #expect(ListenFrame.state(.notAllowed) == Data([0, 0, 0, 12, 2]) + Data("not-allowed".utf8))
    }
}
