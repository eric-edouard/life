import CoreGraphics
import Foundation
import ImageIO
@testable import LifeNotifications
@testable import LifeWire
import Testing
import UniformTypeIdentifiers
import UserNotifications

private let push = "0123456789abcdef"
private let pictureID = "00000000000000000000000000000a02"

private func party(_ ref: String = "person:mai", kind: String = "person") -> String {
    #"{"ref":"\#(ref)","name":"Mai","kind":"\#(kind)","picture":{"id":"\#(pictureID)"}}"#
}

private func note(_ extra: String) throws -> OwnerRequestNotification {
    try #require(
        OwnerRequestNotification.of(
            pushId: push, in: pendingRequests([requestForOwnerJSON(pushId: push, extra: extra)])))
}

private func draft(people: String = "") -> String {
    #","draft":{"to":"Mai","channel":"whatsapp","text":"On my way"\#(people)}"#
}

private func matter(_ onlyParty: String) -> String {
    #","matter":{"id":"m_move","name":"Flat move"\#(onlyParty)}"#
}

/// A pictures folder holding `pictureID`, one flat colour, wider than tall.
private func pictures(isEmpty: Bool = false) throws -> URL {
    let folder = URL.temporaryDirectory.appending(path: "faces-\(UUID().uuidString)")
    try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
    if !isEmpty { try writePicture(in: folder) }
    return folder
}

private func writePicture(in folder: URL) throws {
    let space = try #require(CGColorSpace(name: CGColorSpace.sRGB))
    let context = try #require(
        CGContext(
            data: nil, width: 300, height: 200, bitsPerComponent: 8, bytesPerRow: 0, space: space,
            bitmapInfo: CGImageAlphaInfo.noneSkipLast.rawValue))
    context.setFillColor(red: 1, green: 0, blue: 0, alpha: 1)
    context.fill(CGRect(x: 0, y: 0, width: 300, height: 200))
    let file = Party.Picture.file(pictureID, in: folder)
    let destination = try #require(
        CGImageDestinationCreateWithURL(file as CFURL, UTType.jpeg.identifier as CFString, 1, nil))
    CGImageDestinationAddImage(destination, try #require(context.makeImage()), nil)
    #expect(CGImageDestinationFinalize(destination))
}

private func cornerAlpha(_ image: CGImage) throws -> UInt8 {
    let data = try #require(image.dataProvider?.data as Data?)
    return data[3]
}

@Test func aDraftToOnePersonShowsThemAndNoOneElse() throws {
    let identity = #","networkIdentity":{"network":"WhatsApp","party":\#(party())}"#
    #expect(try note(draft() + identity).face?.ref == "person:mai")
    // A group, a recipient Life only guesses, and a mail or a chat Life resolved to no one: as before.
    #expect(try note(draft(people: #","people":4"#) + identity).face == nil)
    let guess = #","confirm":[\#(requestForOwnerJSON(pushId: "1111111111111111"))]"#
    #expect(try note(draft() + identity + guess).face == nil)
    // Guessed still, though the guess is asked nowhere ("I don't care").
    let guessed = #","networkIdentity":{"network":"WhatsApp","isPartyGuessed":true,"party":\#(party())}"#
    #expect(try note(draft() + guessed).face == nil)
    #expect(try note(draft() + guessed.replacing("true", with: #""?""#)).face == nil)
    #expect(try note(draft()).face == nil)
    // A mail to one address only one party holds; Life names no one for any other mail.
    let mail = #","draft":{"to":"mai@example.com","from":"me@example.com","subject":"Friday","text":"Hello"}"#
    let addressee = #","mailParty":\#(party())"#
    #expect(try note(mail + addressee).face?.ref == "person:mai")
    #expect(try note(mail + addressee + guess).face == nil)
    #expect(try note(mail).face == nil)
    // Never the matter's person on a draft that goes to someone else.
    #expect(try note(draft() + matter(#","onlyParty":\#(party("person:noor"))"#)).face == nil)
}

@Test func aMatterWithOnePersonShowsThemAndAnyOtherCardStaysAsItWas() throws {
    let one = matter(#","onlyParty":\#(party())"#)
    #expect(try note(one).face?.ref == "person:mai")
    // Several people or none: Life names no one.
    #expect(try note(matter("")).face == nil)
    #expect(try note("").face == nil)
    // Him, and a payment whose payee no account names.
    #expect(try note(matter(#","onlyParty":\#(party("person:me"))"#)).face == nil)
    #expect(try note(one + #","needs":[{"kind":"amount","line":"200 euros"}]"#).face == nil)
    // Who someone is: a face would read as the answer.
    let who = requestForOwnerJSON(pushId: push, extra: one).replacing(#""agent question""#, with: #""name""#)
    #expect(try #require(OwnerRequestNotification.of(pushId: push, in: pendingRequests([who]))).face == nil)
}

@Test func theFaceIsNeverKeptWithADraftsNotification() throws {
    let shown = try note(draft() + #","networkIdentity":{"network":"WhatsApp","party":\#(party())}"#)
    #expect(shown.face != nil)
    #expect(!shown.kept.values.joined().contains(pictureID))
    #expect(!shown.kept.values.joined().contains("person:mai"))
}

@Test func aPictureOnThePhoneIsAttachedAndEverythingElseStays() throws {
    let folder = try pictures()
    let content = UNMutableNotificationContent()
    content.title = "Draft for Mai is ready"
    content.body = "On my way"
    content.categoryIdentifier = OwnerRequestNotification.sendCategory
    content.threadIdentifier = "m_move"
    content.userInfo = ["pushId": push]
    content.badge = 2
    let face = try note(matter(#","onlyParty":\#(party())"#)).face
    let faced = NotificationFace.adding(face, to: content, from: folder)
    #expect(faced.attachments.count == 1)
    #expect(faced.title == content.title && faced.subtitle.isEmpty && faced.body == content.body)
    // Send and Later come from the category, the answer from what is kept: both untouched.
    #expect(faced.categoryIdentifier == OwnerRequestNotification.sendCategory)
    #expect(faced.userInfo["pushId"] as? String == push)
    #expect(faced.threadIdentifier == "m_move" && faced.badge == 2)
    // iOS takes the attached file: the phone's own picture must still be there.
    #expect(FileManager.default.fileExists(atPath: Party.Picture.file(pictureID, in: folder).path))
}

@Test func aMissingLateOrBrokenPictureLeavesTheNotificationAsItWas() throws {
    let folder = try pictures(isEmpty: true)
    let content = UNMutableNotificationContent()
    // A reminder names no one: Done, Later and Reply stay its category's.
    content.categoryIdentifier = ThreadNotification.reminderCategory
    #expect(NotificationFace.adding(nil, to: content, from: folder) === content)
    let face = try note(matter(#","onlyParty":\#(party())"#)).face
    #expect(NotificationFace.adding(face, to: content, from: folder) === content)
    try Data("no picture".utf8).write(to: Party.Picture.file(pictureID, in: folder))
    #expect(NotificationFace.adding(face, to: content, from: folder) === content)
    // It came too late for that one: the next one shows it.
    try writePicture(in: folder)
    #expect(NotificationFace.adding(face, to: content, from: folder).attachments.count == 1)
}

@Test func aPersonIsRoundAndAnOrganizationSquare() throws {
    let file = Party.Picture.file(pictureID, in: try pictures())
    let person = try #require(NotificationFace.image(at: file, isRound: true))
    let organization = try #require(NotificationFace.image(at: file, isRound: false))
    #expect(person.width == person.height && person.width <= NotificationFace.pixels)
    #expect(organization.width == organization.height)
    #expect(try cornerAlpha(person) == 0)
    #expect(try cornerAlpha(organization) == 255)
}
