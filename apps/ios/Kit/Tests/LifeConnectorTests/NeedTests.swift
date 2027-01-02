@testable import LifeNotifications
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

private func call(_ number: String, line: String = "Call Kit Rowan, +33 1 99 00 12 34") throws -> RequestForOwner.Need {
    let fields = [
        "kind": "call", "line": line, "name": "Kit Rowan", "number": number, "role": "Notary",
        "source": "Kit’s mail of 20 Nov", "url": "https://evil.example.test",
    ]
    return try JSONDecoder().decode(RequestForOwner.Need.self, from: JSONEncoder().encode(fields))
}

@Test func aCallDialsTheNumberItShows() throws {
    let shown = try #require(try call("+33199001234").call)
    #expect(shown.url.absoluteString == "tel:+33199001234")
    #expect(shown.number == "+33 1 99 00 12 34")
    #expect([shown.name, shown.role, shown.source] == ["Kit Rowan", "Notary", "Kit’s mail of 20 Nov"])
    // Life's grouping of another number is never shown over the one dialled.
    #expect(try call("+33199001235").call?.number == "+33199001235")
}

@Test(arguments: [
    "0199001234", "33199001234", "+0199001234", "112", "+112", "15", "3639", "*21#", "+33199001234#", "+33*199001234",
    "+33199001234,12", "+33199001234;ext=2", "+33 1 99 00 12 34", "+33199001234\n", "+1800FLOWERS",
    "tel:+33199001234", "+1234567890123456", "+٣٣١٩٩٠٠١٢٣٤",
])
func aCallThisPhoneWontDialIsItsLineAlone(number: String) throws {
    let refused = try call(number)
    #expect(refused.call == nil)
    #expect(refused.rows == [NeedRow(glyph: .note, text: "Call Kit Rowan, +33 1 99 00 12 34")])
}

@Test func aFieldInAShapeThisBuildDoesNotKnowFallsBackToTheLine() throws {
    let rows = try need(#"{"kind":"amount","line":"4,500 THB","value":"lots"}"#).rows
    #expect(rows == [NeedRow(glyph: .note, text: "4,500 THB")])
}

@Test func lifesDoneSeenOnACardDecodesAndAnUnknownStateIsTolerated() throws {
    let card =
        #"{"ref":"dec_1","cardVersion":"0000000000000000","group":"agent question","title":"t","question":"q","asker":"a","options":[],"clips":[],"likelyPeople":[],"links":[],"doneSeen":{"state":"not_found","line":"Not in your accounts yet"}}"#
    let ownerRequest = try JSONDecoder().decode(RequestForOwner.self, from: Data(card.utf8))
    #expect(ownerRequest.doneSeen == RequestForOwner.DoneSeen(state: .notFound, line: "Not in your accounts yet"))
    let later = card.replacingOccurrences(of: "not_found", with: "refunded")
    #expect(try JSONDecoder().decode(RequestForOwner.self, from: Data(later.utf8)).doneSeen?.state == .unknown)
}

@Test func anUnknownTakesStillLetsHimAnswerInWordsOnAnAgentsCard() throws {
    let card =
        #"{"ref":"dec_1","cardVersion":"0000000000000000","group":"agent question","title":"t","question":"q","asker":"a","options":[{"id":"slip","label":"Send the slip","takes":"file"}],"clips":[],"likelyPeople":[],"links":[]}"#
    let ownerRequest = try JSONDecoder().decode(RequestForOwner.self, from: Data(card.utf8))
    #expect(ownerRequest.options[0].takes == .unknown)
    #expect(ownerRequest.answer(ownerRequest.options[0]) == nil)
    #expect(ownerRequest.takesOwnWords)
}

@Test func hisWordThatAStepIsDoneIsHeldAndNeverANotificationButton() throws {
    let card =
        #"{"ref":"dec_1","cardVersion":"0000000000000000","group":"agent question","title":"t","question":"Is it done?","asker":"a","options":[{"id":"done","label":"It’s done","ends":"step"},{"id":"later","label":"Later","role":"later"}],"clips":[],"likelyPeople":[],"links":[]}"#
    let ownerRequest = try JSONDecoder().decode(RequestForOwner.self, from: Data(card.utf8))
    #expect(ownerRequest.options[0].ends == .step)
    #expect(ownerRequest.isEnding(AnswerRequest(ref: "dec_1", options: ["done"])))
    #expect(!ownerRequest.isEnding(AnswerRequest(ref: "dec_1", options: ["done"], note: "and paid")))
    #expect(!ownerRequest.isEnding(AnswerRequest(ref: "dec_1", options: ["later"])))
    let ids = OwnerRequestNotification.actions(ownerRequest).map(\.identifier)
    #expect(ids == ["reply", "later"])
    #expect(OwnerRequestNotification.answer("option:done", typed: nil, to: ownerRequest) == nil)
    #expect(
        OwnerRequestNotification.answer("later", typed: nil, to: ownerRequest)
            == .later(ownerRequest.ref))
    #expect(
        OwnerRequestNotification.answer("reply", typed: "Still waiting", to: ownerRequest)
            == AnswerRequest(
                ref: ownerRequest.ref, options: [], note: "Still waiting", cardVersion: ownerRequest.cardVersion))
}

@Test func aPlaceShowsItsNameThenEachHttpsLinkByATap() throws {
    let rows = try need(
        #"{"kind":"place","line":"Paint shop","name":"Paint shop","googleMapsUrl":"https://maps.example.test/g","boltUrl":"http://ride.example.test/r"}"#
    ).rows
    #expect(rows.map(\.text) == ["Paint shop", "Google Maps"])
    #expect(rows[1].action == .open(URL(string: "https://maps.example.test/g")!, label: "Open in Google Maps"))
}

@Test func notYetSaysTheDayTheCardComesBack() throws {
    let result = try JSONDecoder().decode(
        AnswerResult.self,
        from: Data(
            #"{"ref":"move:m/s","kind":"your move","changed":{"answer":"not-yet","matter":"m","step":"s","until":"2026-11-24"}}"#
                .utf8))
    #expect(
        result.changed?.askAgainLine(locale: Locale(identifier: "en_GB"), timeZone: .gmt)
            == "Life asks again Tue 24 Nov.")
    // Held, its card gone, the toast says the same — never "Snoozed".
    let held = ActionState<ActionProof>.succeeded(.answered(result), steps: [])
    let said = try #require(held.heldAnswerWords(as: "Not yet"))
    #expect(said.words == result.changed?.askAgainLine() && said.isDone)
    #expect(!said.words.localizedStandardContains("snooz"))

    let later = try JSONDecoder().decode(
        AnswerResult.self,
        from: Data(
            #"{"ref":"move:m/s","kind":"your move","changed":{"answer":"later","matter":"m","step":"s","until":"2026-11-24"}}"#
                .utf8))
    #expect(later.changed?.askAgainLine(locale: Locale(identifier: "en_GB"), timeZone: .gmt) == "Back Tue 24 Nov.")

    // Server-chosen instant in `changed.until` (e.g. Later with no `until` sent): shows the returned time, not just day.
    let laterInstant = try JSONDecoder().decode(
        AnswerResult.self,
        from: Data(
            #"{"ref":"dec_1","kind":"agent question","changed":{"answer":"later","until":"2026-12-19T11:30:00Z"}}"#
                .utf8))
    #expect(
        laterInstant.changed?.askAgainLine(locale: Locale(identifier: "en_GB"), timeZone: .gmt)
            == "Back Sat 19 Dec, 11:30.")
    let outcome = AnswerOutcome.of(
        .succeeded(.answered(laterInstant), steps: []), option: nil, needs: nil,
        locale: Locale(identifier: "en_GB"), timeZone: .gmt)
    #expect(outcome == AnswerOutcome(state: .later, line: "Back Sat 19 Dec, 11:30"))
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
    func ownerRequest(holder: String) throws -> RequestForOwner {
        let party = #"{"ref":"person:paul","name":"Paul Garnier","kind":"person","line":null,"picture":null}"#
        let need = #"{"kind":"account","line":"x","number":"FR76 3000","holder":"\#(holder)"}"#
        let json = """
            {"ref":"c1","cardVersion":"0000000000000000","group":"agent question","title":"t","question":"q","asker":"Codex",
             "options":[],"clips":[],"likelyPeople":[\(party)],"links":[],"needs":[\(need)],
             "deadline":"2026-11-19T18:00:00Z"}
            """
        let decoder = JSONDecoder()
        decoder.dateDecodingStrategy = .iso8601
        return try decoder.decode(RequestForOwner.self, from: Data(json.utf8))
    }
    #expect(try ownerRequest(holder: "Paul Garnier").namedPayee?.ref == "person:paul")
    #expect(try ownerRequest(holder: "Plomberie Garnier").namedPayee == nil)
}
