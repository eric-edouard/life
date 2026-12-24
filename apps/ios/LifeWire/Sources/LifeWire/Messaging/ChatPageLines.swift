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
    /// What a call card in a chat shows: direction, outcome, known duration (distinguishing missed, explicit 0 s,
    /// and unknown) and time.
    public struct Presentation: Sendable, Equatable {
        public let title: String
        public let detail: String
        public let isMissedIncoming: Bool
        public let accessibilityLabel: String
    }

    /// Known call duration in seconds formatted for display; nil when unknown or negative.
    public var formattedDuration: String? {
        guard let seconds, seconds >= 0 else { return nil }
        if seconds < 60 { return "\(seconds) s" }
        let minutes = Int((Double(seconds) / 60).rounded())
        if minutes < 60 { return "\(minutes) min" }
        let hours = minutes / 60
        let remainder = minutes % 60
        return remainder == 0 ? "\(hours) h" : "\(hours) h \(remainder) min"
    }

    /// Direction, outcome, known duration and clock time for a call card.
    public func presentation(
        fromMe: Bool, at: Date, calendar: Calendar, locale: Locale = .autoupdatingCurrent
    ) -> Presentation {
        let kind = video ? "video call" : "call"
        let time = unbroken(chatTimeOf(at, calendar: calendar, locale: locale))
        let isMissedIncoming = missed && !fromMe
        let title: String
        let detail: String
        if isMissedIncoming {
            title = "Missed \(kind)"
            detail = time
        } else if missed {
            title = "Outgoing \(kind)"
            detail = "No answer · \(time)"
        } else {
            title = "\(fromMe ? "Outgoing" : "Incoming") \(kind)"
            detail = formattedDuration.map { "\($0) · \(time)" } ?? time
        }
        let spokenDetail = detail.replacingOccurrences(of: " · ", with: ", ")
        return Presentation(
            title: title,
            detail: detail,
            isMissedIncoming: isMissedIncoming,
            accessibilityLabel: "\(title), \(spokenDetail)"
        )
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

/// The same conversation identity on a row, page, info sheet and forwarding destination.
/// A stack contains participants, even when only one person has a photo.
public struct ChatFace: Hashable, Sendable {
    public let name: String
    public let kind: Party.Kind?
    public let pictureID: String?
    public let isGroup: Bool

    public init(name: String, kind: Party.Kind? = nil, picture: ChatPicture? = nil, isGroup: Bool = false) {
        self.name = name
        self.isGroup = isGroup
        self.kind = isGroup ? nil : kind
        pictureID = picture?.oneID
    }

    public func typingLine(_ names: [String]) -> String? {
        guard let first = names.first else { return nil }
        guard isGroup else { return "typing…" }
        return names.count == 1 ? "\(first) is typing…" : "\(names.formatted(.list(type: .and))) are typing…"
    }
}

extension ChatPageChat {
    public var face: ChatFace { ChatFace(name: name, kind: partyKind, picture: picture, isGroup: isGroup) }
}
