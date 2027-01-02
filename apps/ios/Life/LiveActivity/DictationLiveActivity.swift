import Foundation
import Glance

/// A dictation for Life's chat, outside Life: from when he leaves the app with it recording until it ends. One that ended
/// with him away says so. Coming back leaves it be: iOS hides it while Life is in front, and he may leave again.
@MainActor
final class DictationLiveActivity {
    private let host: LifeActivityHost
    /// The recording that shows, and when it began. Kept after he dismisses it: the same one never comes back.
    private var shown: (id: UUID, since: Date)?
    private var renewing: Task<Void, Never>?

    init(host: LifeActivityHost) { self.host = host }

    /// `since`: when the recording under way began; nil once none records.
    func follow(since: Date?, isAway: Bool) {
        if let shown, shown.since != since {
            renewing?.cancel()
            // Ended with him away: it says so until he opens Life.
            if isAway, since == nil {
                host.update(shown.id, .dictating(state: .stopped))
            } else {
                host.end(shown.id, nil, stays: nil)
                self.shown = nil
            }
        }
        guard let since, isAway, shown == nil else { return }
        let (id, lead) = (UUID(), LifeActivityState.Lead.dictating(state: .recording(since: since)))
        // iOS starts one only while the app is still in front: refused, the next time he leaves tries again.
        guard case .started = host.start(id, lead) else { return }
        shown = (id, since)
        renewing = Task { [host] in
            while !Task.isCancelled {
                do { try await Task.sleep(for: .seconds(DictatingState.renewsEvery)) } catch { return }
                host.update(id, lead)
            }
        }
    }
}
