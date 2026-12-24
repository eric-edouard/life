import Foundation

/// What a chat page says in words, read off the chat wire alone: its head's subline, its first line, its day lines, a
/// call's line and a message's time. The page draws them as they are.
extension ChatPageChat {
    /// The capabilities of the message's or composer's own chat, including a member of a merged page.
    public func takes(in chat: ChatRef) -> ChatTakes? {
        if ref == chat { return takes }
        return merged?.first { $0.ref == chat }?.takes
    }

    public func signals(in chat: ChatRef) -> ChatSignals? {
        if ref == chat { return signals }
        return merged?.first { $0.ref == chat }?.signals
    }

    /// Its networks: a merged page's chats', newest first and each once, else its own.
    public var networks: [String] {
        guard let merged else { return ref.map { [$0.source] } ?? [] }
        var seen = Set<String>()
        return merged.sorted { $0.last.at > $1.last.at }.map(\.ref.source).filter { seen.insert($0).inserted }
    }

    /// Under its name in the head: "WhatsApp", "Telegram · 7 people", a merged page's "WhatsApp and iMessage".
    public var subline: String { chatSublineOf(networks: networks, isGroup: isGroup, members: members) }

    /// Over the archive's first message: "Start of your WhatsApp history with Ben · since 28 Apr 2011", a group's "in
    /// Climbing Sundays".
    public func startLine(since first: Date, calendar: Calendar, locale: Locale = .autoupdatingCurrent) -> String {
        let names = networks.map(NetworkName.name).formatted(.list(type: .and))
        let day = first.formatted(style(calendar, locale).day().month(.abbreviated).year())
        return "Start of your \(names) history \(isGroup ? "in" : "with") \(name) · \(unbroken("since \(day)"))"
    }
}

extension ChatCall {
    /// Its line in the chat: "Missed video call · 21:04", "Call · 12 min", "Video call · 1 h 5 min", "Call · 21:04"
    /// while its length is unknown.
    public func line(at: Date, calendar: Calendar, locale: Locale = .autoupdatingCurrent) -> String {
        let kind = video ? "video call" : "call"
        if missed { return "Missed \(kind) · \(chatTimeOf(at, calendar: calendar, locale: locale))" }
        let title = kind.prefix(1).uppercased() + kind.dropFirst()
        guard let seconds, seconds > 0 else {
            return "\(title) · \(chatTimeOf(at, calendar: calendar, locale: locale))"
        }
        let minutes = Int((Double(seconds) / 60).rounded())
        let length =
            seconds < 60 ? "\(seconds) s" : minutes < 60 ? "\(minutes) min" : "\(minutes / 60) h \(minutes % 60) min"
        return "\(title) · \(length)"
    }
}

/// A chat's subline under its name, its page's head or its row's before the page is read: "WhatsApp", "Telegram · 7
/// people", a merged chat's "WhatsApp and iMessage".
public func chatSublineOf(networks: [String], isGroup: Bool, members: Int) -> String {
    let names = networks.map(NetworkName.name).formatted(.list(type: .and))
    return isGroup ? "\(names) · \(members) people" : names
}

/// A message's time on its bubble: "21:04" (the locale's clock).
public func chatTimeOf(_ date: Date, calendar: Calendar, locale: Locale = .autoupdatingCurrent) -> String {
    date.formatted(style(calendar, locale).hour().minute())
}

/// A day's line between a chat's messages: "Today", "Yesterday", "Tue 3 Dec", with its year before this one (as the
/// locale writes it).
public func chatDayOf(_ day: Date, now: Date, calendar: Calendar, locale: Locale = .autoupdatingCurrent) -> String {
    let today = calendar.startOfDay(for: now)
    let start = calendar.startOfDay(for: day)
    if start == today { return "Today" }
    if calendar.date(byAdding: .day, value: 1, to: start) == today { return "Yesterday" }
    let style = style(calendar, locale).weekday(.abbreviated).day().month(.abbreviated)
    return day.formatted(calendar.isDate(day, equalTo: now, toGranularity: .year) ? style : style.year())
}

/// `words` that never break across lines ("since 9 Dec 2026", "5:30 PM"): each space a no-break one, so a date or a
/// time never dangles alone on the next line.
public func unbroken(_ words: String) -> String {
    words.replacingOccurrences(of: " ", with: "\u{00A0}").replacingOccurrences(of: "\u{202F}", with: "\u{00A0}")
}

private func style(_ calendar: Calendar, _ locale: Locale) -> Date.FormatStyle {
    Date.FormatStyle(locale: locale, calendar: calendar, timeZone: calendar.timeZone)
}

extension ChatPicture {
    /// A stack contains participants, even when only one person has a photo.
    public var headerPicture: ChatPicture? {
        if case .one = self { return self }
        return nil
    }
}
