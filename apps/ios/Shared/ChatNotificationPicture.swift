import Foundation
import LifeNotifications
import LifeTransport
import LifeWire
import SwiftUI
import UIKit
import UserNotifications

/// A chat's notification with its picture in front, as the iPhone's extension and the Mac app both show it.
nonisolated enum ChatNotificationPicture {
    /// `written` with the chat's picture in front, or beside its words when the system refuses. `outcome` is where the
    /// picture came from and whether the system took it, for the app's events: never a name.
    static func adding(
        _ found: (picture: Data, origin: String), to written: UNNotificationContent,
        from payload: ChatMessageNotificationPayload
    ) -> (content: UNNotificationContent, outcome: [String: String]) {
        do {
            let shown = try ChatMessageNotification.communication(written, from: payload, picture: found.picture)
            return (shown, ["picture": found.origin, "front": "yes"])
        } catch {
            let beside = NotificationFace.adding(
                ChatMessageNotification.face(of: payload), to: written, from: AppGroup.pictures)
            return (beside, ["picture": found.origin, "front": "refused \((error as NSError).code)"])
        }
    }

    /// The chat's picture and where it came from: this device's copy, else Life's (never kept here: `PictureCache` alone
    /// keeps them, with its rule for hidden people), else its initial.
    static func find(
        for payload: ChatMessageNotificationPayload, from api: any PeoplePicturesLifeAPI, target: PairingTarget,
        fallbackColor: Color
    ) async -> (picture: Data, origin: String) {
        func drawn() -> Data { DrawnFace.png(name: payload.name, isGroup: payload.isGroup, background: fallbackColor) }
        guard let id = payload.chatPicture?.oneID, Party.Picture.isID(id) else { return (drawn(), "initial") }
        let kept = FileManager.default.contents(atPath: Party.Picture.file(id, in: AppGroup.pictures).path)
        if let square = kept.flatMap(NotificationFace.square) { return (square, "phone") }
        do {
            let sent = try await api.readPeopleAndOrganizationPictures([id], for: target, timeout: seconds)
                .pictures.first { $0.id == id }
            return sent.flatMap { NotificationFace.square($0.data) }.map { ($0, "life") } ?? (drawn(), "initial")
        } catch {
            return (drawn(), "initial \(MCPError.of(error).kind)")
        }
    }
    /// How long the picture may go without an answer; a dropped connection is tried once more.
    private static let seconds: TimeInterval = 4
}

/// What stands in front of a chat's notification when Life has no picture of it: the app's own picture-less face (its
/// hue, its initial, people for a group), drawn solid since iOS shows one image in light and dark alike.
nonisolated enum DrawnFace {
    static func png(name: String, isGroup: Bool, background: Color) -> Data {
        let side = CGFloat(216)
        let light = UITraitCollection(userInterfaceStyle: .light)
        let hue = UIColor(background).resolvedColor(with: light)
        let format = UIGraphicsImageRendererFormat()
        format.scale = 1
        return UIGraphicsImageRenderer(size: CGSize(width: side, height: side), format: format).pngData { context in
            hue.setFill()
            context.fill(CGRect(x: 0, y: 0, width: side, height: side))
            let initial = SaidWords.initials(name).prefix(1)
            if isGroup || initial.isEmpty {
                let look = UIImage.SymbolConfiguration(pointSize: side * 0.4, weight: .medium)
                guard
                    let symbol = UIImage(
                        systemName: isGroup ? "person.2.fill" : "person.fill", withConfiguration: look)?
                        .withTintColor(.white, renderingMode: .alwaysOriginal)
                else { return }
                symbol.draw(at: CGPoint(x: (side - symbol.size.width) / 2, y: (side - symbol.size.height) / 2))
            } else {
                let letter = NSAttributedString(
                    string: String(initial),
                    attributes: [
                        .font: UIFont.systemFont(ofSize: side * 0.46, weight: .semibold),
                        .foregroundColor: UIColor.white,
                    ])
                let size = letter.size()
                letter.draw(at: CGPoint(x: (side - size.width) / 2, y: (side - size.height) / 2))
            }
        }
    }
}
