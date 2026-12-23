@testable import LifeWire
import Foundation
import Testing
import Wire

// A chat page's words (§10.4): its head's subline, its first line, its day pills, calls and times.

private let gb = Locale(identifier: "en_GB")

private var utc: Calendar {
    var calendar = Calendar(identifier: .gregorian)
    calendar.timeZone = .gmt
    return calendar
}

private func at(_ text: String) -> Date { Date(wire: text)! }

@Test func aChatsHeadNamesItsNetworksAndAGroupsPeople() throws {
    let one = try ChatPage.parsed(wireText("life/read_messaging_chat_page.json")).chat
    #expect(one.subline == "WhatsApp")
    #expect(
        one.startLine(since: at("2011-04-28T10:00:00Z"), calendar: utc, locale: gb)
            == "Start of your WhatsApp history with Ben · since\u{00A0}28\u{00A0}Apr\u{00A0}2011")

    let group = try ChatPage.parsed(
        edited("read_messaging_chat_page") { page in
            var chat = try #require(page["chat"] as? [String: Any])
            (chat["isGroup"], chat["members"], chat["name"]) = (true, 7, "Climbing Sundays")
            page["chat"] = chat
        }
    ).chat
    #expect(group.subline == "WhatsApp · 7 people")
    #expect(
        group.startLine(since: at("2011-04-28T10:00:00Z"), calendar: utc, locale: gb)
            == "Start of your WhatsApp history in Climbing Sundays · since\u{00A0}28\u{00A0}Apr\u{00A0}2011")

    // A merged page: its chats' networks, newest first.
    let merged = try ChatPage.parsed(wireText("life/read_messaging_chat_page_person.json")).chat
    #expect(merged.networks == ["telegram", "whatsapp"])
    #expect(merged.subline == "Telegram and WhatsApp")
}

@Test func aCallSaysWhatItWasAndHowLong() {
    let when = at("2026-12-09T21:04:00Z")
    let line = { (call: ChatCall) in call.line(at: when, calendar: utc, locale: gb) }
    #expect(line(ChatCall(seconds: nil, video: true, missed: true)) == "Missed video call · 21:04")
    #expect(line(ChatCall(seconds: nil, video: false, missed: true)) == "Missed call · 21:04")
    #expect(line(ChatCall(seconds: 720, video: false, missed: false)) == "Call · 12 min")
    #expect(line(ChatCall(seconds: 45, video: false, missed: false)) == "Call · 45 s")
    #expect(line(ChatCall(seconds: 3900, video: true, missed: false)) == "Video call · 1 h 5 min")
    #expect(line(ChatCall(seconds: nil, video: false, missed: false)) == "Call · 21:04")
}

@Test func aDayPillSaysTodayYesterdayThenTheDate() {
    let now = at("2026-12-09T10:00:00Z")
    let day = { chatDayOf(at($0), now: now, calendar: utc, locale: gb) }
    #expect(day("2026-12-09T00:10:00Z") == "Today")
    #expect(day("2026-12-08T23:50:00Z") == "Yesterday")
    #expect(day("2026-12-03T12:00:00Z") == "Thu 3 Dec")
    #expect(day("2025-12-03T12:00:00Z") == "Wed, 3 Dec 2025")
}

/// Case `merged-chat-opens-each-app`: each network of a merged chat opens its own chat; one that opens nowhere has no
/// mark, and a message's menu names its own chat's app.
@Test func aMergedChatsNetworksEachOpenTheirOwnChat() throws {
    let chat = try ChatPage.parsed(
        edited("read_messaging_chat_page_person") { page in
            var chat = try #require(page["chat"] as? [String: Any])
            var merged = try #require(chat["merged"] as? [[String: Any]])
            for i in merged.indices where (merged[i]["ref"] as? String)?.hasPrefix("chat:whatsapp") == true {
                merged[i]["open"] = ["label": "Open in WhatsApp", "url": "whatsapp://send?phone=33600000001"]
            }
            chat["merged"] = merged
            page["chat"] = chat
        }
    ).chat
    #expect(chat.networkOpens.map(\.network) == ["whatsapp"])
    #expect(chat.networkOpens.first?.open?.label == "Open in WhatsApp")
    let members = try #require(chat.merged)
    #expect(members.map { chat.open(in: $0.ref)?.appName } == [nil, "WhatsApp"])

    let one = try ChatPage.parsed(wireText("life/read_messaging_chat_page.json")).chat
    #expect(one.networkOpens.map(\.network) == ["whatsapp"])
    #expect(try #require(one.ref).source == "whatsapp" && one.open(in: one.ref!) == one.open)
}
