import LifeConnector
import LifeUI
import SwiftUI

/// His sent words fly into his new bubble, as a message does in Messages: from the composer, or from the quick answer
/// he tapped. A copy of the bubble flies over everything (the composer's glass included) from where he sent to the
/// bubble's live place in the thread; the bubble itself shows once the copy lands.
@Observable
final class SendFlight {
    struct Flight: Equatable {
        let entryID: UUID
        let source: CGRect
        var words = ""
        var files: [ThreadFile] = []
        /// A chat's bubble, in its network's look (`ChatLook.of`); nil: his turn in Life's thread.
        var network: String?
        /// The bubble's live frame, once the thread has laid it out.
        var target: CGRect?
        var hasLeft = false
    }

    private static let ttl: TimeInterval = 1.0

    /// The composer's last global frame.
    private var fieldFrame: CGRect = .zero
    /// A tapped quick answer's frame, used by the next launch instead of the composer's.
    private var tappedFrame: CGRect?
    private var launchedAt = Date.distantPast
    private(set) var flight: Flight?

    func recordField(_ frame: CGRect) {
        if !frame.isEmpty { fieldFrame = frame }
    }

    /// A send made in `send` leaves from this tapped control rather than the composer; after it, the composer again.
    func leaving(from frame: CGRect?, _ send: () -> Void) {
        tappedFrame = frame
        defer { tappedFrame = nil }
        send()
    }

    /// Arms a flight for a newly appended thread entry, from the tapped control or else the composer.
    func launch(entryID: UUID) {
        let source = tappedFrame ?? fieldFrame
        tappedFrame = nil
        guard !source.isEmpty else { return }
        flight = Flight(entryID: entryID, source: source)
        launchedAt = .now
    }

    /// Whether `entryID`'s bubble waits for its copy to land.
    func isFlying(_ entryID: UUID) -> Bool {
        guard let flight, flight.entryID == entryID else { return false }
        return flight.target != nil || Date.now.timeIntervalSince(launchedAt) < Self.ttl
    }

    /// The bubble reports where it is; the first report starts the copy's flight.
    func land(_ entryID: UUID, at target: CGRect, words: String, files: [ThreadFile], network: String? = nil) {
        guard var flight, flight.entryID == entryID, !target.isEmpty else { return }
        guard Date.now.timeIntervalSince(launchedAt) < Self.ttl else { return }
        let isFirst = flight.target == nil
        flight.target = target
        (flight.words, flight.files, flight.network) = (words, files, network)
        self.flight = flight
        guard isFirst else { return }
        DispatchQueue.main.async {
            guard self.flight?.entryID == entryID else { return }
            Motion.animate(Motion.sendFlight) {
                self.flight?.hasLeft = true
            } completion: {
                if self.flight?.entryID == entryID { self.flight = nil }
            }
        }
    }
}

extension EnvironmentValues {
    @Entry var sendFlight: SendFlight?
}

extension View {
    /// Marks the composer as where a typed send leaves from.
    func sendFlightSource(_ flight: SendFlight) -> some View {
        onGeometryChange(for: CGRect.self) {
            $0.frame(in: .global)
        } action: {
            flight.recordField($0)
        }
    }

    /// His bubble: hidden while its copy flies in, and telling the copy where to land; a chat's in its network's look.
    func sendFlightLanding(id: UUID, words: String, files: [ThreadFile], network: String? = nil) -> some View {
        modifier(SendFlightLanding(entryID: id, words: words, files: files, network: network))
    }
}

private struct SendFlightLanding: ViewModifier {
    let entryID: UUID
    let words: String
    let files: [ThreadFile]
    let network: String?
    @Environment(\.sendFlight) private var flight
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    func body(content: Content) -> some View {
        content
            .opacity(!reduceMotion && flight?.isFlying(entryID) == true ? 0 : 1)
            .onGeometryChange(for: CGRect.self) {
                $0.frame(in: .global)
            } action: { target in
                guard !reduceMotion else { return }
                flight?.land(entryID, at: target, words: words, files: files, network: network)
            }
    }
}

/// The copy: his bubble's row at the thread's width, its trailing edge and middle starting on the control he sent from,
/// scaled to that control's height, then springing to the bubble's place.
/// Drawn by `RootView` over the whole screen, the composer included.
struct SendFlightCopy: View {
    let flight: SendFlight

    var body: some View {
        GeometryReader { space in
            if let f = flight.flight, let target = f.target {
                let origin = space.frame(in: .global).origin
                let scale = min(1, max(0.6, f.source.height / max(target.height, 1)))
                let from = CGPoint(x: f.source.maxX - target.width * scale / 2, y: f.source.midY)
                let at = f.hasLeft ? CGPoint(x: target.midX, y: target.midY) : from
                Group {
                    if let network = f.network {
                        MessageBubble(tone: .sent, look: .of(network)) { Text(f.words).font(.line) }
                            .frame(maxWidth: .infinity, alignment: .trailing)
                    } else {
                        ThreadTurnQuestion(words: f.words, files: f.files)
                    }
                }
                    .frame(width: target.width, height: target.height)
                    .scaleEffect(f.hasLeft ? 1 : scale)
                    .position(x: at.x - origin.x, y: at.y - origin.y)
                    .animation(Motion.sendFlight, value: target)
            }
        }
        .ignoresSafeArea()
        .allowsHitTesting(false)
    }
}
