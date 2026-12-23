import ServerAPI
import Testing

/// An audio on its way, landing when the test says. Like the player, it starts nothing once cancelled.
@MainActor private final class SlowAudio {
    private(set) var started: [String] = []
    private var waiting: [String: CheckedContinuation<Void, Never>] = [:]

    func play(_ id: String) async -> Bool {
        await withCheckedContinuation { waiting[id] = $0 }
        guard !Task.isCancelled else { return false }
        started.append(id)
        return true
    }

    func isAsked(_ id: String) async { while waiting[id] == nil { await Task.yield() } }

    func land(_ id: String) async {
        waiting.removeValue(forKey: id)?.resume()
        for _ in 0..<20 { await Task.yield() }
    }
}

@MainActor @Test func aClipHeMovedOnFromNeverStarts() async {
    let (audio, clip) = (SlowAudio(), ClipPlay())
    var failures = 0
    clip.start("a", play: { await audio.play("a") }, failed: { failures += 1 })
    await audio.isAsked("a")
    #expect(clip.isLoading)
    // He taps Record, answers the clip, or leaves.
    #expect(clip.cancel() == "a")
    #expect(!clip.isLoading)
    await audio.land("a")
    #expect(audio.started.isEmpty && failures == 0)
}

@MainActor @Test func onlyTheNewestPlayEndsTheWait() async {
    let (audio, clip) = (SlowAudio(), ClipPlay())
    clip.start("a", play: { await audio.play("a") })
    await audio.isAsked("a")
    clip.start("b", play: { await audio.play("b") })
    await audio.isAsked("b")
    await audio.land("a")
    #expect(clip.isLoading && audio.started.isEmpty)
    await audio.land("b")
    #expect(!clip.isLoading && audio.started == ["b"])
    #expect(clip.cancel() == "b")
}

@Test func theCountHeSawStaysUntilANewerOne() {
    func known(_ samples: Int) -> OwnerVoiceStatus { OwnerVoiceStatus(state: .ready, exemplars: samples) }
    var standing = VoiceStanding()
    let slow = standing.ask()
    // A sample was saved while a read was on its way: its older count never comes back.
    standing.take(known(25), asked: standing.ask())
    standing.take(known(24), asked: slow)
    #expect(standing.status?.samples == 25)
    for failed in [nil, OwnerVoiceStatus(state: .busy, exemplars: 0), .init(state: .unavailable, exemplars: 0)] {
        standing.take(failed, asked: standing.ask())
        #expect(standing.status?.samples == 25)
    }
    // A newer read may say less: samples can be deleted.
    standing.take(known(20), asked: standing.ask())
    #expect(standing.status?.samples == 20)
    standing.take(.init(state: .unavailable, exemplars: 0, takesRecordings: false), asked: standing.ask())
    #expect(standing.status?.samples == nil)
}
