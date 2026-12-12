import Foundation

/// What a chat row says, read off `ChatRow` alone: its networks' marks, its second line and its time.
extension ChatRow {
    /// The networks its marks show, newest first: a merged row's chats' (two at most, each once), else its own.
    public var networks: [String] {
        guard let merged else { return [source] }
        var seen = Set<String>()
        let sources = merged.sorted { $0.last.at > $1.last.at }.map(\.ref.source).filter { seen.insert($0).inserted }
        return Array(sources.prefix(2))
    }

    /// Its newest message as the second line says it: "You: …" for his, "Ben: …" in a group, the words alone in a 1:1.
    public var previewLine: String {
        let who = last.fromMe ? "You" : isGroup ? last.senderName : nil
        return who.map { "\($0): \(last.preview)" } ?? last.preview
    }

    /// Its picture ids: a group's own picture (held in memory only, `MessagingStore.chatPictures`), and the people's
    /// (a 1:1's, a group's stacked members'), kept as every face's are.
    public var pictureIDs: (chat: [String], people: [String]) {
        switch picture {
        case .one(let id): isGroup ? ([id], []) : ([], [id])
        case .stack(let ids, _): ([], ids)
        case nil: ([], [])
        }
    }
}

/// A chat row's time: "08:12" today, "Tue" within the week, "3 Dec" this year, "3 Dec 2025" before.
public func chatRowTimeOf(_ date: Date, now: Date, calendar: Calendar, locale: Locale = .autoupdatingCurrent)
    -> String
{
    var style = Date.FormatStyle(locale: locale, calendar: calendar, timeZone: calendar.timeZone)
    let today = calendar.startOfDay(for: now)
    if date >= today {
        style = style.hour().minute()
    } else if let weekAgo = calendar.date(byAdding: .day, value: -6, to: today), date >= weekAgo {
        style = style.weekday(.abbreviated)
    } else if calendar.isDate(date, equalTo: now, toGranularity: .year) {
        style = style.day().month(.abbreviated)
    } else {
        style = style.day().month(.abbreviated).year()
    }
    return date.formatted(style)
}

extension ListedReach {
    /// Its line under Messaging’s out-of-reach mark: "Telegram is signed out on your computer". Nil
    /// when ready or when the network’s status is unknown.
    public var notice: String? { reach.notice(label) }
}

extension NetworkReach {
    /// Availability is evidence, distinct from permission to attempt a send.
    public var availability: String {
        switch state {
        case .ready: "Ready"
        case .connecting: "Connecting"
        case .ok, .unknown: "Status unavailable"
        case .down: reads ? "Read only" : "Disconnected"
        case .signedOut: "Signed out"
        }
    }

    /// Network `label`'s status line ("Telegram is signed out on your computer"), on the list and on its chat
    /// pages; nil when ready or when status is unknown.
    public func notice(_ label: String) -> String? {
        switch state {
        case .ready, .ok, .unknown: nil
        case .connecting: "\(label) is connecting"
        case .down where reads: "\(label) is read only"
        case .signedOut: "\(label) is signed out on your computer"
        case .down: "\(label) isn’t connected on your computer"
        }
    }
}

extension ChatMute {
    /// Its value beside Mute in a chat's info: "Until 21:04" today, "Until Tue 21:04" within the week ahead, "Until 16
    /// Dec" past it, "Always".
    public func line(now: Date, calendar: Calendar, locale: Locale = .autoupdatingCurrent) -> String {
        guard case .until(let end) = self else { return "Always" }
        var style = Date.FormatStyle(locale: locale, calendar: calendar, timeZone: calendar.timeZone)
        let today = calendar.startOfDay(for: now)
        if calendar.isDate(end, inSameDayAs: now) {
            style = style.hour().minute()
        } else if let week = calendar.date(byAdding: .day, value: 7, to: today), end < week {
            style = style.weekday(.abbreviated).hour().minute()
        } else {
            style = style.day().month(.abbreviated)
        }
        return "Until \(end.formatted(style))"
    }
}
