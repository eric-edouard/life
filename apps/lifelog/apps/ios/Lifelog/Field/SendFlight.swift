import SwiftUI

/// Encapsulated send-to-bubble launch motion: tracks the input pill's screen frame and springs each newly sent
/// message bubble cleanly from the input bar into its final slot, regardless of thread layout mode (threaded,
/// turn-by-turn, or mixed).
@Observable
final class SendFlight {
    private struct Pending {
        let entryID: UUID
        let source: CGRect
        let launchedAt: Date
    }

    private static let ttl: TimeInterval = 1.0

    /// Last measured global frame of the input field.
    private(set) var sourceFrame: CGRect = .zero
    private var pending: Pending?

    /// Arms a flight for a newly appended thread entry from the input field's current frame.
    func launch(entryID: UUID) {
        guard !sourceFrame.isEmpty else { return }
        pending = Pending(entryID: entryID, source: sourceFrame, launchedAt: .now)
    }

    /// Updates the input field's live global frame from `SendFlightSource`.
    func recordSource(_ frame: CGRect) {
        if !frame.isEmpty { sourceFrame = frame }
    }

    private func livePending(for entryID: UUID) -> Pending? {
        guard let pending, pending.entryID == entryID,
            Date.now.timeIntervalSince(pending.launchedAt) < Self.ttl
        else { return nil }
        return pending
    }

    /// Whether `entryID` is waiting to animate in from the input field.
    func isPending(_ entryID: UUID) -> Bool { livePending(for: entryID) != nil }

    /// Consumes the armed flight for `entryID` once, returning the source frame it should lift from.
    func take(for entryID: UUID) -> CGRect? {
        guard let match = livePending(for: entryID) else { return nil }
        pending = nil
        return match.source
    }
}

extension EnvironmentValues {
    @Entry var sendFlight: SendFlight?
}

extension View {
    /// Marks the input pill as the launch origin for `SendFlight`.
    func sendFlightSource(_ flight: SendFlight) -> some View {
        modifier(SendFlightSource(flight: flight))
    }

    /// Springs a newly sent bubble from the input pill into its settled position in any layout.
    func sendFlightLanding(id: UUID) -> some View {
        modifier(SendFlightLanding(entryID: id))
    }
}

private struct SendFlightSource: ViewModifier {
    let flight: SendFlight

    func body(content: Content) -> some View {
        content.onGeometryChange(for: CGRect.self) {
            $0.frame(in: .global)
        } action: { frame in
            flight.recordSource(frame)
        }
    }
}

private struct SendFlightLanding: ViewModifier {
    let entryID: UUID
    @Environment(\.sendFlight) private var flight
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var offset: CGSize = .zero
    @State private var scale: CGFloat = 1
    @State private var opacity: Double = 1
    @State private var hasLanded = false

    private var awaitsLaunch: Bool { !hasLanded && (flight?.isPending(entryID) == true) }

    func body(content: Content) -> some View {
        content
            .scaleEffect(scale, anchor: .bottomLeading)
            .offset(offset)
            .opacity(awaitsLaunch ? 0 : opacity)
            .onGeometryChange(for: CGRect.self) {
                $0.frame(in: .global)
            } action: { target in
                guard !hasLanded, !target.isEmpty, let source = flight?.take(for: entryID) else { return }
                hasLanded = true
                if reduceMotion {
                    opacity = 0
                    DispatchQueue.main.async {
                        withAnimation(Motion.standard) { opacity = 1 }
                    }
                    return
                }
                let dx = min(max((source.minX + 20) - target.minX, -360), 360)
                let dy = min(max(source.midY - target.midY, 0), 700)
                offset = CGSize(width: dx, height: dy)
                scale = 0.92
                opacity = 0.35
                DispatchQueue.main.async {
                    withAnimation(Motion.sendFlight) {
                        offset = .zero
                        scale = 1
                        opacity = 1
                    }
                }
            }
    }
}
