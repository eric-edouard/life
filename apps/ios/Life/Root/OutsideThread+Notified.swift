import Foundation
import LifeNavigation
import LifeWire
import UIKit

/// Where a tapped notification that names one message or appointment leads: `LifeStore` reads it, the door opens it.
extension OutsideThreadDoor {
    /// Resolves an exact-alert notification's `pushId` via `fetch` and routes directly to the matching message.
    func openExactAlert(
        pushId: String, stamp: PairingStamp,
        allowsChat: Bool, life: LifeStore, toThread: @MainActor () -> Void
    ) async {
        guard let paired = life.pairedLife, !stamp.isMismatched(paired) else {
            toThread()
            return
        }
        let match: ExactAlertTarget
        do {
            let text: String = try await life.readNotingReach { [api = life.api] in
                try await api.fetch(pushId, for: paired.target)
            }
            guard paired.generation == life.parties.generation.current else { return }
            match = try JSONDecoder.wire.decode(ExactAlertTarget.self, from: Data(text.utf8))
        } catch {
            guard paired.generation == life.parties.generation.current else { return }
            replace(with: .ask(.evidence(pushId, origin: stamp.life, client: stamp.client)))
            return
        }
        switch match.destination(allowsChat: allowsChat) {
        case let .chat(target, around):
            replace(with: .messaging(.chatPage(ChatPagePresentation(target: target, around: around))))
        case .message(let ref):
            replace(with: .ask(.evidence(ref, origin: stamp.life, client: stamp.client)))
        }
    }

    /// Resolves an appointment notification (falling back to a live read if the extension read failed) and opens
    /// Calendar at that date, or shows why with a fallback action to open Calendar.
    func openNotifiedAppointment(
        pushId: String, kept: String?, origin: String?, client: String?, life: LifeStore
    ) async {
        let result: Result<Appointment, MCPError> = await life.readNotifiedAppointment(
            pushId: pushId, kept: kept, origin: origin, client: client)
        switch AppointmentOpenResult.of(result) {
        case .open(let url): await UIApplication.shared.open(url)
        case let .fallback(title, message, calendarURL):
            open(
                .confirm(
                    .init(title: title, message: message, action: "Open Calendar") {
                        if let calendarURL { UIApplication.shared.open(calendarURL) }
                    }),
                zoom: .system)
        }
    }
}
