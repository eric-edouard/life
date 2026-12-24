@testable import LifeWire
import Foundation
import Testing
import Wire

private func list(_ name: String) throws -> ChatList {
    try JSONDecoder.wire.decode(ChatList.self, from: Data(wireText("life/\(name).json").utf8))
}

@Test func aRowSaysWhoWroteItsNewestOnlyWhereThatTellsSomething() throws {
    let one = try #require(try list("read_chat_list").chats.first)
    #expect(one.previewLine == "😊 Sticker")  // a 1:1's newest from them: the words alone
    let merged = try list("read_chat_list_merged").chats
    let group = try #require(merged.last)
    #expect(group.previewLine == "Cleo: Who's in for dinner?")
    // A merged row marks its networks newest first, each once.
    #expect(merged.first?.networks == ["telegram", "whatsapp"])
    #expect(group.networks == ["whatsapp"])
}

@Test func aRowNamesEveryPictureItsFaceShows() throws {
    let merged = try list("read_chat_list_merged").chats
    #expect(merged.first?.pictureIDs == ["p_ben"])
    let group = try #require(merged.last)
    #expect(group.picture == .stack(["p_ben", "p_cleo"], more: 0))
    #expect(group.face.isGroup && group.face.pictureID == nil)
    #expect(group.pictureIDs.isEmpty)
}

@Test func listAndPageAgreeOnTheGroupEvenWithOneMemberPhoto() throws {
    let row = try #require(try list("read_chat_list_merged").chats.last)
    for picture in [["stack": ["member"]] as [String: Any], ["id": "team"], [:]] {
        let page = try ChatPage.parsed(
            edited("read_messaging_chat_page") { page in
                var chat = try #require(page["chat"] as? [String: Any])
                chat["name"] = row.name
                chat["isGroup"] = true
                chat["picture"] = picture.isEmpty ? nil : picture
                page["chat"] = chat
            }
        ).chat
        #expect(page.face.isGroup)
        if picture["id"] != nil {
            #expect(page.face.pictureID == "team")
        } else {
            #expect(page.face == row.face)
        }
    }
}

@Test func aRowsTimeIsTheHourTodayTheWeekdayThisWeekThenTheDay() throws {
    var calendar = Calendar(identifier: .gregorian)
    calendar.timeZone = try #require(TimeZone(identifier: "Europe/Paris"))
    let locale = Locale(identifier: "en_GB")
    let now = try #require(Date(wire: "2026-12-09T15:00:00.000Z"))  // Wed 9 Dec, 16:00 in Paris
    let time = { (wire: String) in
        chatRowTimeOf(Date(wire: wire)!, now: now, calendar: calendar, locale: locale)
    }
    #expect(time("2026-12-09T07:12:00.000Z") == "08:12")
    #expect(time("2026-12-08T22:30:00.000Z") == "Tue")  // 23:30 in Paris, yesterday
    #expect(time("2026-12-03T10:00:00.000Z") == "Thu")
    #expect(time("2026-12-02T10:00:00.000Z") == "2 Dec")
    #expect(time("2025-12-03T10:00:00.000Z") == "3 Dec 2025")
}

@Test func aNetworkThatCantSendSaysSoAndOneThatCanSaysNothing() throws {
    let reach = { (state: String) in
        try JSONDecoder.wire.decode(
            ListedReach.self,
            from: Data(
                (#"{"source":"telegram","label":"Telegram","unread":0,"state":"\#(state)","#
                    + #""signals":{"readReceipts":false,"typing":false},"takes":{"readReceipts":false,"typing":false}}"#)
                    .utf8))
    }
    #expect(try reach("signed_out").notice == "Telegram is signed out")
    #expect(try reach("down").notice == "Telegram isn’t connected")
    #expect(try reach("ready").notice == nil)
    #expect(try reach("unknown").notice == nil)
}

@Test func whatsappPhoneListAndSettingsDistinguishBridgeFailureAndHealthyHoldings() throws {
    func listed(_ state: String, reads: Bool = false, why: String? = nil) throws -> ListedReach {
        let whyField = why.map { #","why":"\#($0)""# } ?? ""
        return try JSONDecoder.wire.decode(
            ListedReach.self,
            from: Data(
                (#"{"source":"whatsapp","label":"WhatsApp","unread":0,"state":"\#(state)","reads":\#(reads)\#(whyField),"#
                    + #""signals":{"readReceipts":false,"typing":false},"takes":{"readReceipts":false,"typing":false}}"#)
                    .utf8))
    }
    func integration(_ fields: String) throws -> Integration {
        try JSONDecoder.wire.decode(
            Integration.self,
            from: Data(
                #"{"id":"network:whatsapp","name":"WhatsApp","group":"messaging","icon":"whatsapp","privacy":"",\#(fields)}"#
                    .utf8))
    }

    let absentWhy =
        "The WhatsApp bridge stopped."
    let absent = try listed("down", reads: false, why: absentWhy)
    let absentInt = try integration(
        #""state":"broken","requirements":[{"kind":"sign_in","with":"network","done":true}],"why":"\#(absentWhy)""#
    )
    #expect(absent.notice == "WhatsApp isn’t connected")
    #expect(
        absent.reach.noticeMessage(for: "whatsapp", integration: absentInt, defaultMessage: "fallback") == absentWhy)
    #expect(absent.availability(in: absentInt) == "Disconnected")
    #expect(absent.isFlaggedInSettings(in: absentInt))
    #expect(absent.settingsNote(in: absentInt)?.text == absentWhy)
    #expect(absent.settingsNote(in: absentInt)?.isFlagged == true)

    // Healthy: ready, no list notice, holdings in settings, no troubleshooting notice.
    let healthy = try listed("ready")
    let healthyInt = try integration(
        #""state":"working","requirements":[{"kind":"sign_in","with":"network","done":true}],"bridgeLinked":true,"holds":"48,000 messages since 2014""#
    )
    #expect(healthy.notice == nil)
    #expect(healthy.availability(in: healthyInt) == "Ready")
    #expect(!healthy.isFlaggedInSettings(in: healthyInt))
    #expect(healthy.settingsNote(in: healthyInt)?.text == "48,000 messages since 2014")
    #expect(healthy.settingsNote(in: healthyInt)?.isFlagged == false)
}

@Test func muteSaysUntilWhenInWordsThatFitHowFarAway() throws {
    var calendar = Calendar(identifier: .gregorian)
    calendar.timeZone = try #require(TimeZone(identifier: "Europe/Paris"))
    let locale = Locale(identifier: "en_GB")
    let now = try #require(Date(wire: "2026-12-09T15:00:00.000Z"))  // Wed 9 Dec, 16:00 in Paris
    let line = { (wire: String) in
        ChatMute.until(Date(wire: wire)!).line(now: now, calendar: calendar, locale: locale)
    }
    #expect(line("2026-12-09T16:00:00.000Z") == "Until 17:00")
    #expect(line("2026-12-10T00:00:00.000Z") == "Until Thu 01:00")
    #expect(line("2026-12-16T14:00:00.000Z") == "Until 16 Dec")
    #expect(ChatMute.always.line(now: now, calendar: calendar, locale: locale) == "Always")
}
