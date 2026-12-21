import AudioPipeline
import Capture
import Foundation
import Glance
import PendantProtocol
import ServerAPI
import Synchronization

/// A "Hey Life" ask's live words: the pendant's frames since it began listening, sent about once a second to the
/// paired computer (`POST /dictation/hey-life`), which previews them with its local Parakeet. The words show only on
/// this phone (`HeyLifeState.words`); the ask itself still comes the normal way. A held or failed preview shows no
/// new words, nothing more.
@MainActor
final class HeyLifeLiveWords {
    private struct Heard: Sendable {
        let ask: UUID
        var packets: [Data] = []
        var from: Date?
        var to: Date?
        var isListening = true
    }

    /// About the pendant's pace: each hearing takes everything since the wake, so a slower beat only delays words.
    private static let every: Duration = .seconds(1)

    nonisolated private let heard = Mutex<Heard?>(nil)
    private var listening: UUID?
    private var run: Task<Void, Never>?

    /// Each live pendant page, kept only while an ask listens.
    nonisolated func observe(_ page: StoredAudioPage) {
        heard.withLock { heard in
            guard var now = heard, now.isListening, !page.packets.isEmpty else { return }
            let seconds = Double(page.packets.count) * Double(DeviceKind.packetMillis) / 1000
            now.from = now.from ?? page.receivedAt.addingTimeInterval(-seconds)
            now.to = page.receivedAt
            now.packets += page.packets
            heard = now
        }
    }

    /// Follows the newest ask: while it listens its words are heard about once a second; once it stops, one last
    /// hearing of all it heard, then nothing. A newer ask drops the older one's.
    func follow(
        _ ask: HeyLifeState?, client: @escaping @MainActor () -> ServerClient?,
        words: @escaping @MainActor (String, UUID) -> Void
    ) {
        let now = ask?.phase == .listening ? ask?.id : nil
        guard now != listening else { return }
        if let now {
            run?.cancel()
            heard.withLock { $0 = Heard(ask: now) }
            run = Task { [weak self] in await self?.hear(now, client: client, words: words) }
        } else {
            heard.withLock { $0?.isListening = false }
        }
        listening = now
    }

    private func hear(
        _ ask: UUID, client: @MainActor () -> ServerClient?, words: @MainActor (String, UUID) -> Void
    ) async {
        var (sent, posts, worded, firstWordsS) = (0, 0, 0, nil as Double?)
        let started = Date.now
        while !Task.isCancelled {
            try? await Task.sleep(for: Self.every)
            guard let now = heard.withLock({ $0 }), now.ask == ask, !Task.isCancelled else { return }
            if now.packets.count > sent, let from = now.from, let to = now.to, let client = client(),
                let ogg = try? DictationRecording.oggOpus(pendantPackets: now.packets)
            {
                sent = now.packets.count
                posts += 1
                if let text = try? await client.heyLifeWords(ogg, from: from, to: to), !Task.isCancelled,
                    !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
                {
                    worded += 1
                    firstWordsS = firstWordsS ?? Date.now.timeIntervalSince(started)
                    words(text, ask)
                }
            }
            guard now.isListening else { break }
        }
        heard.withLock { if $0?.ask == ask { $0 = nil } }
        // Counts and seconds only, never the words.
        appEvent(
            "hey_life.live_words",
            [
                "posts": "\(posts)", "worded": "\(worded)",
                "firstWordsS": firstWordsS.map { String(format: "%.1f", $0) } ?? "",
            ])
    }
}
