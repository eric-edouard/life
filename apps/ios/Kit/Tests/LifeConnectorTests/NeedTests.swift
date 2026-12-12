@testable import LifeWire
import Foundation
import Testing
import UserNotifications

private func need(_ json: String) throws -> RequestForOwner.Need {
    try JSONDecoder().decode(RequestForOwner.Need.self, from: Data(json.utf8))
}

@Test func anAccountDrawsItsBankNumberAndHolderAndCopiesTheDigitsOnly() throws {
    let rows = try need(
        #"{"kind":"account","line":"Bank 012-3-45678-9, Reef Co.","bank":"Bank","number":"012-3-45678-9","holder":"Reef Co."}"#
    ).rows
    #expect(rows.map(\.text) == ["Bank", "012-3-45678-9", "Reef Co."])
    #expect(rows[0].action == nil)
    #expect(rows[2].action == nil)
    #expect(rows[1].action == .copy("0123456789", label: "Copy the account number"))
    #expect(rows[1].isFigure)
}

@Test func anIBANKeepsItsLettersWhenCopied() throws {
    let rows = try need(#"{"kind":"account","line":"FR76 3000 6000 0112","number":"FR76 3000 6000 0112"}"#).rows
    #expect(rows[0].action == .copy("FR76300060000112", label: "Copy the account number"))
}

@Test func aLinkToAnotherAppIsItsLineAlone() throws {
    let rows = try need(#"{"kind":"link","line":"Open the shop","url":"shopapp://pay.example.test/1"}"#).rows
    #expect(rows == [NeedRow(glyph: .note, text: "Open the shop")])
}

@Test func anAmountShowsLifesWordsAndCopiesThePlainNumber() throws {
    let whole = try need(#"{"kind":"amount","line":"4,500 THB","value":4500,"currency":"THB"}"#).rows
    #expect(whole.map(\.text) == ["4,500 THB"])
    #expect(whole[0].action == .copy("4500", label: "Copy the amount"))
    let cents = try need(#"{"kind":"amount","line":"39.90 €","value":39.9,"currency":"EUR"}"#).rows
    #expect(cents[0].action == .copy("39.90", label: "Copy the amount"))
}

@Test func aLinkShowsItsFullHostAndOpensOnlyByATap() throws {
    let rows = try need(
        #"{"kind":"link","line":"Pay on Fibrenet","vendor":"Fibrenet","url":"https://billing.fibrenet.example.test/pay/1"}"#
    ).rows
    #expect(rows.map(\.text) == ["Fibrenet"])
    #expect(rows[0].detail == "billing.fibrenet.example.test")
    #expect(
        rows[0].action
            == .open(
                URL(string: "https://billing.fibrenet.example.test/pay/1")!, label: "Open billing.fibrenet.example.test"
            ))
}

// Regression case text-need-copy-default-2026-12-09: every text need carries CopyButton by default unless copy is false.
@Test func aTextCopiesByDefaultUnlessDisabled() throws {
    let copied = try need(#"{"kind":"text","line":"Reference: R-7","label":"Reference","text":"R-7","copy":true}"#).rows
    #expect(copied.map(\.text) == ["Reference: R-7"])
    #expect(copied[0].action == .copy("R-7", label: "Copy Reference"))
    let defaulted = try need(#"{"kind":"text","line":"Bring the receipt","text":"Bring the receipt"}"#).rows
    #expect(defaulted[0].action == .copy("Bring the receipt", label: "Copy it"))
    let disabled = try need(#"{"kind":"text","line":"Bring the receipt","text":"Bring the receipt","copy":false}"#).rows
    #expect(disabled[0].action == nil)
}

@Test func aKindThisBuildDoesNotKnowIsItsLineAlone() throws {
    let rows = try need(#"{"kind":"cash","line":"Hand over 500 THB","notes":[500]}"#).rows
    #expect(rows == [NeedRow(glyph: .note, text: "Hand over 500 THB")])
}

@Test func aFieldInAShapeThisBuildDoesNotKnowFallsBackToTheLine() throws {
    let rows = try need(#"{"kind":"amount","line":"4,500 THB","value":"lots"}"#).rows
    #expect(rows == [NeedRow(glyph: .note, text: "4,500 THB")])
}

@Test func lifesDoneSeenOnACardDecodesAndAnUnknownStateIsTolerated() throws {
    let card =
        #"{"ref":"dec_1","cardVersion":"0000000000000000","group":"agent question","title":"t","question":"q","asker":"a","options":[],"clips":[],"likelyPeople":[],"links":[],"doneSeen":{"state":"not_found","line":"Not in your accounts yet"}}"#
    let decision = try JSONDecoder().decode(RequestForOwner.self, from: Data(card.utf8))
    #expect(decision.doneSeen == RequestForOwner.DoneSeen(state: .notFound, line: "Not in your accounts yet"))
    let later = card.replacingOccurrences(of: "not_found", with: "refunded")
    #expect(try JSONDecoder().decode(RequestForOwner.self, from: Data(later.utf8)).doneSeen?.state == .unknown)
}

@Test func anUnknownTakesStillLetsHimAnswerInWordsOnAnAgentsCard() throws {
    let card =
        #"{"ref":"dec_1","cardVersion":"0000000000000000","group":"agent question","title":"t","question":"q","asker":"a","options":[{"id":"slip","label":"Send the slip","takes":"file"}],"clips":[],"likelyPeople":[],"links":[]}"#
    let decision = try JSONDecoder().decode(RequestForOwner.self, from: Data(card.utf8))
    #expect(decision.options[0].takes == .unknown)
    #expect(decision.answer(decision.options[0]) == nil)
    #expect(decision.takesOwnWords)
}

@Test func hisWordThatAStepIsDoneIsHeldAndNeverANotificationButton() throws {
    let card =
        #"{"ref":"dec_1","cardVersion":"0000000000000000","group":"agent question","title":"t","question":"Is it done?","asker":"a","options":[{"id":"done","label":"It’s done","ends":"step"},{"id":"later","label":"Later","role":"later"}],"clips":[],"likelyPeople":[],"links":[]}"#
    let decision = try JSONDecoder().decode(RequestForOwner.self, from: Data(card.utf8))
    #expect(decision.options[0].ends == .step)
    #expect(decision.isEnding(AnswerRequest(ref: "dec_1", options: ["done"])))
    #expect(!decision.isEnding(AnswerRequest(ref: "dec_1", options: ["done"], note: "and paid")))
    #expect(!decision.isEnding(AnswerRequest(ref: "dec_1", options: ["later"])))
    let ids = OwnerRequestNotification.actions(decision).map(\.identifier)
    #expect(ids == ["reply", "later"])
    #expect(OwnerRequestNotification.answer("option:done", typed: nil, to: decision) == nil)
    #expect(
        OwnerRequestNotification.answer("later", typed: nil, to: decision)
            == .later(decision.ref))
    #expect(
        OwnerRequestNotification.answer("reply", typed: "Still waiting", to: decision)
            == AnswerRequest(ref: decision.ref, options: [], note: "Still waiting", cardVersion: decision.cardVersion))
}

@Test func aPlaceShowsItsNameThenEachHttpsLinkByATap() throws {
    let rows = try need(
        #"{"kind":"place","line":"Paint shop","name":"Paint shop","googleMapsUrl":"https://maps.example.test/g","boltUrl":"http://ride.example.test/r"}"#
    ).rows
    #expect(rows.map(\.text) == ["Paint shop", "Google Maps"])
    #expect(rows[1].action == .open(URL(string: "https://maps.example.test/g")!, label: "Open in Google Maps"))
}

@Test func notNowSaysTheDayTheCardComesBack() throws {
    let result = try JSONDecoder().decode(
        AnswerResult.self,
        from: Data(
            #"{"ref":"move:m/s","kind":"your move","changed":{"answer":"not-now","matter":"m","step":"s","until":"2026-11-24"}}"#
                .utf8))
    #expect(
        result.changed?.snoozed(locale: Locale(identifier: "en_GB"), timeZone: .gmt) == "Snoozed until Tue 24 Nov.")
    // Held in the Inbox, its card gone, the toast says the same.
    let held = ActionState<ActionProof>.succeeded(.answered(result), steps: [])
    let said = try #require(held.heldAnswerWords(as: "Not now"))
    #expect(said.words == result.changed?.snoozed() && said.isDone)
}

@Test func anAppShowsItsNameAndOpensOnlyAnHTTPSLink() throws {
    let rows = try need(#"{"kind":"app","line":"In Grab","name":"Grab","url":"https://grab.example.test/a"}"#).rows
    #expect(rows.map(\.text) == ["Grab"])
    #expect(rows[0].detail == "grab.example.test")
    #expect(rows[0].action == .open(URL(string: "https://grab.example.test/a")!, label: "Open grab.example.test"))
    #expect(try need(#"{"kind":"app","line":"In Grab","name":"Grab","url":"grab://x"}"#).rows[0].action == nil)
}

@Test func anEventShowsItsTimeItsPlaceAndWhenItReminds() throws {
    let rows = try need(
        #"{"kind":"event","line":"Dive course, 2026-12-01 08:00","place":"Blue Reef","reminders":[60,1440,30]}"#
    ).rows
    #expect(
        rows.map(\.text) == [
            "Dive course, 2026-12-01 08:00", "Blue Reef", "Reminders: 1 h before, 1 day before, 30 min before",
        ])
}

@Test(arguments: [
    ("https://www.paypal.com/request/x", "paypal.com", true),
    ("https://paypal.com", "paypal.com", true),
    ("https://evil.example/?u=paypal.com", "paypal.com", false),
    ("https://evil.example/paypal.com/pay", "paypal.com", false),
    ("https://paypal.com.evil.io/x", "paypal.com", false),
    ("https://notpaypal.com/x", "paypal.com", false),
    ("https://fernway-bakery.fr/order", "paypal.com", false),
    ("https://www.google.com/maps/place/x", "google.com/maps", true),
    ("https://www.google.com/mapsfoo", "google.com/maps", false),
    ("https://www.google.com/search?q=maps", "google.com/maps", false),
    ("https://evil.example/google.com/maps/x", "google.com/maps", false),
    ("paypal.com", "paypal.com", false),
    ("tel:+33600000000", "paypal.com", false),
    ("mailto:a@paypal.com", "paypal.com", false),
])
func aLinkIsAKindOnlyByItsOwnHost(link: String, entry: String, expected: Bool) throws {
    let url = try #require(URL(string: link))
    #expect(LinkHost.matches(url, entry: entry) == expected)
}

@Test func aLinkRowOpensOnlyHttps() throws {
    let secure = try need(#"{"kind":"link","line":"Pay","url":"https://pay.example.test/1"}"#).rows
    #expect(secure.first?.action != nil)
    for url in ["http://pay.example.test/1", "tel:+33600000000", "mailto:a@example.test", "shopapp://x/1"] {
        let rows = try need(#"{"kind":"link","line":"Pay","url":"\#(url)"}"#).rows
        #expect(rows.allSatisfy { $0.action == nil })
    }
}

@Test func aPaymentShowsOnlyThePayeeItsAccountNames() throws {
    func decision(holder: String) throws -> RequestForOwner {
        let party = #"{"ref":"person:paul","name":"Paul Garnier","kind":"person","line":null,"picture":null}"#
        let need = #"{"kind":"account","line":"x","number":"FR76 3000","holder":"\#(holder)"}"#
        let json = """
            {"ref":"c1","cardVersion":"0000000000000000","group":"agent question","title":"t","question":"q","asker":"Codex","openingPart":"now",
             "options":[],"clips":[],"likelyPeople":[\(party)],"links":[],"needs":[\(need)],
             "deadline":"2026-11-19T18:00:00Z"}
            """
        let decoder = JSONDecoder()
        decoder.dateDecodingStrategy = .iso8601
        return try decoder.decode(RequestForOwner.self, from: Data(json.utf8))
    }
    #expect(try decision(holder: "Paul Garnier").namedPayee?.ref == "person:paul")
    #expect(try decision(holder: "Plomberie Garnier").namedPayee == nil)
}
