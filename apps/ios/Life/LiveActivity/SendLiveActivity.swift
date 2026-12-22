import Foundation
import Glance
import LifeWire

/// An answer of his that sends something, outside Life: only one still going after `SendState.slowAfter`, and only when
/// nothing else shows. It says how the send ended, a failure in the server's own words, then goes.
@MainActor
final class SendLiveActivity {
    private let host: LifeActivityHost

    init(host: LifeActivityHost) { self.host = host }

    /// A send began: call what comes back once with how it ended.
    func began() -> (ActionState<ActionProof>) -> Void {
        let id = UUID()
        let showing = Task { [host] in
            do { try await Task.sleep(for: .seconds(SendState.slowAfter)) } catch { return }
            // iOS refuses it with the app away, and that is right: he left before it was slow.
            if host.live.isEmpty { _ = host.start(id, .send(state: .sending)) }
        }
        return { [host] outcome in
            showing.cancel()
            // Nothing to end when none started for it, or a newer ask took its place.
            switch outcome {
            case .succeeded: host.end(id, .send(state: .sent), stays: SendState.sentStays)
            case .failed(let failure, _):
                host.end(id, .send(state: .failed(line: failure.reason)), stays: HeyLifeActivityStep.endStays)
            case .idle, .running: host.end(id, nil, stays: nil)
            }
        }
    }
}
