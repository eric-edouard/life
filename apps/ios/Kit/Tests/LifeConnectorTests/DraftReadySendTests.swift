@testable import LifeNotifications
@testable import LifeWire
import Foundation
import Testing
import UserNotifications

/// Regression case `draft-ready-send-only-when-sendable`: a chat draft whose card asks who it goes to is still
/// draft-ready (ids alone on disk), but its expanded notification offers no Send, which would only be refused.
@Test func aDraftReadyNotificationOffersSendOnlyWhenTheCardCanBeSentFromIt() throws {
    let sendable = try #require(OwnerRequestNotification.of(pushId: "0123456789abcdef", in: pendingRequests([drafted])))
    let ids = { (note: OwnerRequestNotification) in
        OwnerRequestNotification.expandedActions(userInfo: note.kept)?.map(\.identifier)
    }
    #expect(sendable.draftReady?.isSendable == true)
    #expect(
        ids(sendable) == [OwnerRequestNotification.send, DraftReadyNotification.edit, OwnerRequestNotification.later])
    let asking = drafted.replacingOccurrences(
        of: #""draft":"#, with: #""confirm":[\#(requestForOwnerJSON(pushId: "fedcba9876543210"))],"draft":"#)
    let unsure = try #require(OwnerRequestNotification.of(pushId: "0123456789abcdef", in: pendingRequests([asking])))
    #expect(unsure.draftReady?.isSendable == false)
    #expect(ids(unsure) == [DraftReadyNotification.edit, OwnerRequestNotification.later])
}

/// Regression case `draft-ready-unreadable-kept-refuses`: a draft-ready notification whose kept ids no longer read (an
/// older shape) proves nothing about the words shown: its Send is refused and not offered, never sending the card's
/// current draft unchecked.
@Test func aDraftReadyNotificationWhoseKeptIdsDontReadNeverSends() throws {
    let card = try #require(OwnerRequestNotification.card(in: ["requestForOwner": drafted]))
    let old: [AnyHashable: Any] = [DraftReadyNotification.keptKey: #"{"digest":"0000"}"#]
    #expect(DraftReadyNotification.refusal(of: card, in: old) == DraftReadyNotification.changed)
    #expect(
        OwnerRequestNotification.expandedActions(userInfo: old)?.map(\.identifier)
            == [DraftReadyNotification.edit, OwnerRequestNotification.later])
    #expect(DraftReadyNotification.refusal(of: card, in: [:]) == nil)
}

/// Regression case `card-notification-keeps-category-actions`: a card's push whose card the service extension couldn't
/// read in time keeps nothing, so its expanded view leaves the category's Reply… and Later instead of clearing them.
@Test func aCardNotificationThatKeptNoCardKeepsItsCategoryActions() {
    #expect(OwnerRequestNotification.expandedActions(userInfo: ["kind": "requestForOwner.new"]) == nil)
    #expect(OwnerRequestNotification.expandedActions(userInfo: [:]) == nil)
}
