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

@Test func aGroupsOwnPictureIsTheChatsAndStackedOnesArePeoples() throws {
    let merged = try list("read_chat_list_merged").chats
    #expect(merged.first?.pictureIDs.people == ["p_ben"] && merged.first?.pictureIDs.chat == [])
    #expect(merged.last?.pictureIDs.people == ["p_ben", "p_cleo"])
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

@Test func whatsappPhoneListAndSettingsDistinguishDesktopRecoveryProgressAndHealthyHoldings() throws {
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

    // Missing permission: access guidance only.
    let noAccess = try listed("signed_out", why: "Turn on Full Disk Access for Life in System Settings.")
    let noAccessInt = try integration(
        #""state":"waiting_on_user","requirements":[{"kind":"permission","check":"full_disk_access","done":false}],"why":"Turn on Full Disk Access for Life in System Settings.""#
    )
    #expect(noAccess.availability(in: noAccessInt) == "Needs access")
    #expect(noAccess.isFlaggedInSettings(in: noAccessInt))
    #expect(noAccess.settingsNote(in: noAccessInt)?.text == "Turn on Full Disk Access for Life in System Settings.")
    #expect(
        noAccess.reach.noticeMessage(for: "whatsapp", integration: noAccessInt, defaultMessage: "fallback")
            == "Turn on Full Disk Access for Life in System Settings.")

    // Absent Desktop file: Desktop recovery text, down, flagged, no sending sign-in.
    let absentWhy =
        "Life can’t find WhatsApp’s local chats on this Mac. Open WhatsApp Desktop on this Mac and link it if it shows a QR code."
    let absent = try listed("down", reads: false, why: absentWhy)
    let absentInt = try integration(
        #""state":"broken","requirements":[{"kind":"permission","check":"full_disk_access","done":true}],"storeAbsent":true,"why":"\#(absentWhy)""#
    )
    #expect(absent.notice == "WhatsApp isn’t connected")
    #expect(
        absent.reach.noticeMessage(for: "whatsapp", integration: absentInt, defaultMessage: "fallback") == absentWhy)
    #expect(absent.availability(in: absentInt) == "Disconnected")
    #expect(absent.isFlaggedInSettings(in: absentInt))
    #expect(absent.settingsNote(in: absentInt)?.text == absentWhy)
    #expect(absent.settingsNote(in: absentInt)?.isFlagged == true)

    // First copy in progress: connecting with saved record count.
    let copying = try listed("connecting")
    let copyingInt = try integration(
        #""state":"connecting","requirements":[{"kind":"permission","check":"full_disk_access","done":true}],"backfill":"Copying WhatsApp chats (4,000 archived records saved)","holds":"4,000 messages since 2019""#
    )
    #expect(copying.notice == "WhatsApp is connecting")
    #expect(
        copying.reach.noticeMessage(for: "whatsapp", integration: copyingInt, defaultMessage: "fallback")
            == "Copying WhatsApp chats (4,000 archived records saved)")
    #expect(copying.availability(in: copyingInt) == "Connecting")
    #expect(!copying.isFlaggedInSettings(in: copyingInt))
    #expect(copying.settingsNote(in: copyingInt)?.text == "Copying WhatsApp chats (4,000 archived records saved)")
    #expect(copying.settingsNote(in: copyingInt)?.isFlagged == false)

    // Sending-only unavailable: read-only reach and reconnect message.
    let readOnly = try listed(
        "signed_out", reads: true, why: "Reconnect in Life → Settings → Messaging to send again.")
    let readOnlyInt = try integration(
        #""state":"waiting_on_user","requirements":[{"kind":"permission","check":"full_disk_access","done":true}],"bridgeLinked":false,"canReconnectFromPhone":true,"needsSignIn":true,"holds":"48,000 messages since 2014","why":"Reconnect in Life → Settings → Messaging to send again.""#
    )
    #expect(readOnly.notice == "WhatsApp sending paused")
    #expect(
        readOnly.reach.noticeMessage(
            for: "whatsapp", integration: readOnlyInt, defaultMessage: "You can still read your chats")
            == "You can still read your chats")
    #expect(readOnly.availability(in: readOnlyInt) == "Read only")
    #expect(readOnly.settingsNote(in: readOnlyInt)?.text == "Reconnect in Life → Settings → Messaging to send again.")

    // Healthy: ready, no list notice, holdings in settings, no troubleshooting notice.
    let healthy = try listed("ready")
    let healthyInt = try integration(
        #""state":"working","requirements":[{"kind":"permission","check":"full_disk_access","done":true}],"bridgeLinked":true,"holds":"48,000 messages since 2014""#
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
