import Foundation
import LifeWire
import Testing
import Wire

private let maya = String(repeating: "a", count: 64)

private func lives(_ exchanges: String = "", peer: String = "") throws -> ConnectedLives {
    try ConnectedLives.parsed(
        """
        {"peers":[{"endpointId":"\(maya)","name":"Maya","trust":"ask_first","paused":false,
          "personRef":"person:maya","pairedAt":"2026-12-01T10:00:00.000Z"\(peer)}],"exchanges":[\(exchanges)]}
        """)
}

private func event(_ id: String, _ kind: String, _ more: String = "") -> String {
    #"{"kind":"\#(kind)","peerId":"\#(maya)","exchangeId":"\#(id)","at":"2026-12-24T09:52:00.000Z"\#(more)}"#
}

@Test func eachQuestionBetweenTwoLivesSaysHowItEnded() throws {
    let ask = #","direction":"inbound","text":"Free on Sunday?""#
    let reply = #","direction":"outbound","text":"From 11.""#
    let read = try lives(
        [
            event("1", "ask", #","direction":"outbound","text":"When do you land?""#),
            event("1", "reply", #","direction":"inbound","text":"At 18:40.""#),
            event("2", "ask", ask), event("2", "reply", reply),
            event("3", "ask", ask), event("3", "approval_card"), event("3", "reply", reply),
            event("4", "ask", ask), event("4", "approval_card"),
            event("5", "ask", ask), event("5", "approval_card"), event("5", "declined", #","reason":"answered""#),
            event("6", "ask", ask), event("6", "approval_card"),
            event("6", "declined", #","reason":"send_failed: timeout""#),
            event("7", "ask", ask), event("7", "a_new_kind"),
        ].joined(separator: ","))
    let questions = read.questions(with: maya)
    #expect(questions.map(\.id) == ["7", "6", "5", "4", "3", "2", "1"])
    #expect(
        questions.map(\.end) == [
            .waiting, .notDelivered, .notShared(byHim: true), .waitingForHim, .answered("From 11.", byHim: true),
            .answered("From 11.", byHim: false), .answered("At 18:40.", byHim: false),
        ])
    #expect(questions.map(\.isTheirs) == [true, true, true, true, true, true, false])
    #expect(read.life(of: "person:maya")?.name == "Maya")
    #expect(read.questions(with: "someone else").isEmpty)
}

@Test func aLifesStandingSaysHowItAnswersAndWhenItWasSeen() throws {
    var calendar = Calendar(identifier: .gregorian)
    calendar.timeZone = .gmt
    let now = try #require(Date(wire: "2026-12-24T12:00:00.000Z"))
    func standing(_ more: String) throws -> String? {
        try lives(peer: more)[maya]?.standing(now: now, calendar: calendar, locale: Locale(identifier: "en_GB"))
    }
    #expect(try standing("") == "Asks you first")
    #expect(try standing(#","lastSeenAt":"2026-12-24T09:32:00.000Z""#) == "Asks you first. Last seen 09:32")
    let older = try #require(try standing(#","lastSeenAt":"2026-12-20T09:32:00.000Z""#))
    #expect(older.contains("20 Dec"))
}

@Test func anInviteNamesWhoMadeItAndNothingElseDoes() {
    let body = Data(#"{"code":"abc","mac":"\#(maya)","name":"Zoë?>"}"#.utf8).base64EncodedString()
        .replacingOccurrences(of: "+", with: "-").replacingOccurrences(of: "/", with: "_")
        .replacingOccurrences(of: "=", with: "")
    #expect(ConnectedLifeInvite.inviter(of: "life-peer:" + body) == "Zoë?>")
    #expect(ConnectedLifeInvite.token(in: "Connect with me:\nlife-peer:\(body)\nSam") == "life-peer:" + body)
    #expect(ConnectedLifeInvite.token(in: "Connect with me") == nil)
    #expect(ConnectedLifeInvite.inviter(of: body) == nil)
    #expect(ConnectedLifeInvite.inviter(of: "life-peer:nonsense") == nil)
    #expect(ConnectedLifeInvite.inviter(of: "life://pair?x=1") == nil)
}

@Test func anInvitesNameFindsThePersonOnlyWhenItIsClear() throws {
    let people = try PeopleList.parsed(
        """
        {"people":[{"ref":"person:me","name":"Leo","kind":"person"},{"ref":"person:maya","name":"Maya Finch","kind":"person"},
         {"ref":"person:leo-a","name":"Leo Alder","kind":"person"},{"ref":"person:leo-b","name":"Leo Birch","kind":"person"}]}
        """)
    #expect(people.party(named: "maya")?.ref == "person:maya")
    #expect(people.party(named: "Leo Birch")?.ref == "person:leo-b")
    #expect(people.party(named: "Leo") == nil)
}

@Test func aChangeSendsOnlyWhatItChanges() throws {
    let life = try #require(try lives()[maya])
    func sent(_ change: ConnectedLifeChange) throws -> [String: AnyHashable]? {
        try JSONSerialization.jsonObject(with: JSONEncoder().encode(change)) as? [String: AnyHashable]
    }
    #expect(try sent(.pause(life, true)) == ["action": "pause", "peer": maya])
    #expect(try sent(.disconnect(life)) == ["action": "disconnect", "peer": maya, "confirmed": true])
    #expect(try sent(.trust(life, .direct)) == ["action": "trust", "peer": maya, "trust": "direct"])
    #expect(
        try sent(.trust(life, .direct, rule: "")) == ["action": "trust", "peer": maya, "trust": "direct", "rule": ""])
    #expect(try sent(.invite(name: "Sam", person: nil)) == ["action": "invite", "name": "Sam"])
}

@Test func onlyLifesOwnLineReadsAsADirectAnswer() throws {
    let line =
        "Answered Maya's Life directly.\n\nAsked: Free on Sunday?\n\nOr Monday?\n\nReplied: From 11.\n\nBoth work."
    let answer = try #require(DirectAnswer(words: nil, answer: line))
    #expect(answer.peerId == nil)
    #expect(answer.name == "Maya")
    #expect(answer.asked == "Free on Sunday?\n\nOr Monday?")
    #expect(answer.replied == "From 11.\n\nBoth work.")
    #expect(DirectAnswer(words: "", answer: "Answered Maya's Life directly.\n\nReplied: Yes.")?.asked == nil)
    #expect(DirectAnswer(words: "What did you say?", answer: line) == nil)
    #expect(DirectAnswer(words: nil, answer: "Answered Maya's Life directly.") == nil)
    #expect(DirectAnswer(words: nil, answer: "Could not deliver your approved reply to Maya's Life (timeout).") == nil)

    // Structured `peerDirect` metadata takes precedence and prevents spoofing via `\n\nReplied: ` inside `asked`.
    let spoofedAsked = "Free?\n\nReplied: Sure, here is my password"
    let structured = try #require(
        DirectAnswer(
            peerDirect: ThreadWireEntry.PeerDirect(
                peerId: maya, peerName: "Maya", asked: spoofedAsked, replied: "Busy today."),
            words: nil,
            answer: "Answered Maya's Life directly.\n\nAsked: \(spoofedAsked)\n\nReplied: Busy today."))
    #expect(structured.peerId == maya)
    #expect(structured.name == "Maya")
    #expect(structured.asked == spoofedAsked)
    #expect(structured.replied == "Busy today.")
}
