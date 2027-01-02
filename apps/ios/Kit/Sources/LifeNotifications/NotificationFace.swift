import CoreGraphics
import Foundation
import ImageIO
import LifeWire
import UniformTypeIdentifiers
import UserNotifications

/// The picture on a card's notification, of the one person or organization it concerns (`concernedParty`): a plain
/// attachment beside Life's words. Never a communication notification (`INSendMessageIntent`): iOS would make the
/// person the sender of words Life wrote. A chat's own message is one (`ChatMessageNotification.communication`). Only a picture already on the phone is used, so it never makes one wait.
public enum NotificationFace {
    /// The pictures' own size, and the most this ever decodes: the extension has little memory.
    static let pixels = 216

    /// `content` with `party`'s picture from `directory`; `content` itself with no party, no picture on the phone, or
    /// one that can't be read.
    public static func adding(_ party: Party?, to content: UNNotificationContent, from directory: URL)
        -> UNNotificationContent
    {
        guard let party, let id = party.picture?.id, Party.Picture.isID(id),
            let image = image(at: Party.Picture.file(id, in: directory), isRound: party.kind != .organization),
            let attachment = attachment(of: image),
            let faced = content.mutableCopy() as? UNMutableNotificationContent
        else { return content }
        faced.attachments = [attachment]
        return faced
    }

    /// A picture's file (`PictureCache` keeps them) as one small square, for iOS to cut round; nil when it isn't one.
    public static func square(_ picture: Data) -> Data? {
        guard let source = CGImageSourceCreateWithData(picture as CFData, nil),
            let image = image(of: source, isRound: false)
        else { return nil }
        let data = NSMutableData()
        guard let destination = CGImageDestinationCreateWithData(data, UTType.png.identifier as CFString, 1, nil)
        else { return nil }
        CGImageDestinationAddImage(destination, image, nil)
        return CGImageDestinationFinalize(destination) ? data as Data : nil
    }

    /// The picture filling a square, a person's cut round. An organization's stays square: iOS rounds its corners.
    static func image(at file: URL, isRound: Bool) -> CGImage? {
        CGImageSourceCreateWithURL(file as CFURL, nil).flatMap { image(of: $0, isRound: isRound) }
    }

    private static func image(of source: CGImageSource, isRound: Bool) -> CGImage? {
        let options: [CFString: Any] = [
            kCGImageSourceCreateThumbnailFromImageAlways: true, kCGImageSourceCreateThumbnailWithTransform: true,
            kCGImageSourceThumbnailMaxPixelSize: pixels,
        ]
        guard let picture = CGImageSourceCreateThumbnailAtIndex(source, 0, options as CFDictionary),
            let space = CGColorSpace(name: CGColorSpace.sRGB)
        else { return nil }
        let side = min(picture.width, picture.height)
        guard
            let context = CGContext(
                data: nil, width: side, height: side, bitsPerComponent: 8, bytesPerRow: 0, space: space,
                bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue)
        else { return nil }
        if isRound {
            context.addEllipse(in: CGRect(x: 0, y: 0, width: side, height: side))
            context.clip()
        }
        context.draw(
            picture,
            in: CGRect(
                x: (side - picture.width) / 2, y: (side - picture.height) / 2, width: picture.width,
                height: picture.height))
        return context.makeImage()
    }

    /// A copy of its own: iOS moves an attachment's file away, and the kept picture must stay.
    private static func attachment(of image: CGImage) -> UNNotificationAttachment? {
        let file = URL.temporaryDirectory.appending(path: "\(UUID().uuidString).png")
        guard
            let destination = CGImageDestinationCreateWithURL(
                file as CFURL, UTType.png.identifier as CFString, 1, nil)
        else { return nil }
        CGImageDestinationAddImage(destination, image, nil)
        guard CGImageDestinationFinalize(destination) else { return nil }
        do {
            return try UNNotificationAttachment(identifier: "face", url: file)
        } catch {
            // iOS refused the picture: the notification goes without one.
            return nil
        }
    }
}
