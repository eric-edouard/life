import Foundation
import LifeMessaging
import LifeNavigation
import LifeWire
import UIKit

/// Where a tapped notification that names one message or appointment leads: `LifeStore` reads it, the door opens it.
extension OutsideThreadDoor {
    /// A tapped `msg:` ref: its chat, on the message; else `otherwise`, its evidence. Dropped if other pages opened or
    /// closed, or the pairing changed, while Life was asked.
    func openMessage(
        _ message: MessageRef, replaceAll: Bool = false, messaging: MessagingStore, life: LifeStore,
        otherwise: @escaping @MainActor () -> Void
    ) {
        let was = shown.map(\.id)
        let generation = life.parties.generation.current
        Task { @MainActor in
            let found = await messaging.chatHolding(message)
            guard generation == life.parties.generation.current, was == shown.map(\.id) else { return }
            guard let found else { return otherwise() }
            let page = OutsideThread.chatPage(
                ChatPagePresentation(target: .chat(found.chat), name: found.name, around: message))
            if replaceAll { replace(with: page) } else { open(page) }
        }
    }

    /// The chat page in front can't show its message: its evidence takes its place, on the same tab.
    func showEvidence(_ message: MessageRef, inPlaceOf presentation: ChatPagePresentation) {
        guard case .chatPage(let top)? = messagingPath.last?.what, top == presentation else { return }
        messagingPath.removeLast()
        open(.ask(.evidence(message.description)))
    }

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
            replace(with: .chatPage(ChatPagePresentation(target: target, around: around)))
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
                    }))
        }
    }
}
