import CoreGraphics
import Foundation
import ImageIO
import Intents
@testable import LifeNotifications
@testable import LifeWire
import Testing
import UniformTypeIdentifiers
import UserNotifications

@Suite("A chat's message, its picture in front")
struct ChatMessageCommunicationTests {
    private func payload(isGroup: Bool = false) throws -> ChatMessageNotificationPayload {
        try .parsed(
            #"""
            {"pushId":"0123456789abcdef","chatRef":"chat:whatsapp|33600000001@s.whatsapp.net","source":"whatsapp",
             "networkLabel":"WhatsApp","name":"Lake House","isGroup":\#(isGroup),"unreadNewCount":1,"canSend":true,
             "isAlreadyRead":false,"messages":[{"id":"m1","at":"2026-12-28T10:00:00Z","fromMe":false,"kind":"text",
             "senderName":"Ben","text":"Can you call me?"}]}
            """#)
    }

    private func picture(width: Int, height: Int) throws -> Data {
        let space = try #require(CGColorSpace(name: CGColorSpace.sRGB))
        let context = try #require(
            CGContext(
                data: nil, width: width, height: height, bitsPerComponent: 8, bytesPerRow: 0,
                space: space,
                bitmapInfo: CGImageAlphaInfo.noneSkipLast.rawValue))
        let data = NSMutableData()
        let file = try #require(
            CGImageDestinationCreateWithData(data, UTType.jpeg.identifier as CFString, 1, nil))
        let image = try #require(context.makeImage())
        CGImageDestinationAddImage(file, image, nil)
        #expect(CGImageDestinationFinalize(file))
        return data as Data
    }

    @Test("the chat is the one sender, a group too, under the title he reads")
    func sender() throws {
        for isGroup in [false, true] {
            let intent = ChatMessageNotification.intent(
                "Ben: Can you call me?", from: try payload(isGroup: isGroup), picture: try picture(width: 8, height: 8))
            #expect(intent.sender?.displayName == "Lake House on WhatsApp")
            #expect(intent.sender?.image != nil)
            #expect(intent.speakableGroupName == nil && intent.recipients == nil)
            #expect(intent.conversationIdentifier == "0123456789abcdef")
        }
    }

    @Test("iOS is given no number, address or chat id")
    func nothingPersonal() throws {
        let intent = ChatMessageNotification.intent("Hello", from: try payload(), picture: nil)
        let sender = try #require(intent.sender)
        #expect(sender.personHandle?.value == "0123456789abcdef" && sender.personHandle?.type == .unknown)
        #expect(sender.contactIdentifier == nil && sender.customIdentifier == "0123456789abcdef")
    }

    @Test("everything else of the notification stays as it was written")
    func theRestStays() throws {
        let content = UNMutableNotificationContent()
        content.title = "Lake House on WhatsApp"
        content.body = "Ben: Can you call me?"
        content.categoryIdentifier = ChatMessageNotification.category
        content.threadIdentifier = "0123456789abcdef"
        content.userInfo = ["pushId": "0123456789abcdef", ChatMessageNotification.newestIDKey: "m1"]
        content.interruptionLevel = .timeSensitive
        content.sound = .default
        let shown = try ChatMessageNotification.communication(content, from: try payload(isGroup: true), picture: nil)
        #expect(shown.title == content.title && shown.subtitle.isEmpty && shown.body == content.body)
        #expect(shown.categoryIdentifier == ChatMessageNotification.category)
        #expect(shown.threadIdentifier == "0123456789abcdef")
        #expect(shown.userInfo["pushId"] as? String == "0123456789abcdef")
        #expect(shown.userInfo[ChatMessageNotification.newestIDKey] as? String == "m1")
        #expect(shown.interruptionLevel == .timeSensitive && shown.sound != nil)
    }

    @Test("a wide picture becomes one small square; what is no picture becomes none")
    func square() throws {
        let wide = try picture(width: 900, height: 600)
        let data = try #require(NotificationFace.square(wide))
        let source = try #require(CGImageSourceCreateWithData(data as CFData, nil))
        let image = try #require(CGImageSourceCreateImageAtIndex(source, 0, nil))
        #expect(image.width == image.height && image.width <= NotificationFace.pixels)
        #expect(NotificationFace.square(Data("no picture".utf8)) == nil)
    }
}
