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

    /// Group pictures stay in memory. People use their usual picture cache.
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
    /// A healthy native WhatsApp reader does not establish that sending has been linked.
    public func availability(in integration: Integration?) -> String {
        if integration?.needsFullDiskAccess == true { return "Needs access" }
        if source == "whatsapp", reach.state == .ready, integration?.bridgeLinked == false { return "Read only" }
        return reach.availability
    }

    /// Whether Settings → Messaging highlights this network's availability in the flag colour.
    public func isFlaggedInSettings(in integration: Integration?) -> Bool {
        if reach.state == .connecting { return false }
        return reach.state == .signedOut || (reach.state == .down && !reach.reads)
            || integration?.needsSignIn == true
    }

    /// Detail note under a WhatsApp card in Settings → Messaging: recovery, copy progress, read-only reason, or holdings.
    public func settingsNote(in integration: Integration?) -> (text: String, isFlagged: Bool)? {
        guard source == "whatsapp" else { return nil }
        if integration?.needsFullDiskAccess == true {
            return (integration?.why ?? reach.why ?? "Turn on Full Disk Access for Life in System Settings.", true)
        }
        if reach.state == .down, !reach.reads {
            if let text = reach.why ?? integration?.why, !text.isEmpty { return (text, true) }
            return nil
        }
        if reach.state == .connecting {
            if let text = integration?.backfill ?? integration?.why, !text.isEmpty { return (text, false) }
            return ("Waiting for WhatsApp chats from your computer.", false)
        }
        if reach.reads {
            if let text = reach.why ?? integration?.why, !text.isEmpty {
                return (text, reach.state == .signedOut)
            }
            if let holds = integration?.holds, !holds.isEmpty { return (holds, false) }
            return nil
        }
        if reach.state == .ready, let holds = integration?.holds, !holds.isEmpty {
            return (holds, false)
        }
        return nil
    }

    /// Network issue to show in Messaging, if any.
    public var notice: String? { reach.notice(label) }
}

extension NetworkReach {
    /// Availability is evidence, distinct from permission to attempt a send.
    public var availability: String {
        switch state {
        case .ready: "Ready"
        case .connecting: "Connecting"
        case .unknown: "Status unavailable"
        case .down: reads ? "Read only" : "Disconnected"
        case .signedOut: reads ? "Read only" : "Signed out"
        }
    }

    /// Ready and unknown states have no warning.
    public func notice(_ label: String) -> String? {
        switch state {
        case .ready, .unknown: nil
        case .connecting: "\(label) is connecting"
        case .down where reads: "\(label) is read only"
        case .signedOut: reads ? "\(label) sending paused" : "\(label) is signed out"
        case .down: "\(label) isn’t connected"
        }
    }

    /// Secondary detail line for a Messaging notice: access guidance, Desktop recovery, copy progress, or default line.
    public func noticeMessage(for source: String, integration: Integration?, defaultMessage: String?) -> String? {
        if state == .signedOut, integration?.needsFullDiskAccess == true {
            return integration?.why ?? why
        }
        guard source == "whatsapp" else { return defaultMessage }
        if state == .down, !reads {
            return why ?? integration?.why ?? defaultMessage
        }
        if state == .connecting {
            return integration?.backfill ?? integration?.why ?? defaultMessage
        }
        return defaultMessage
    }
}

extension ChatMute {
    /// Show the mute end time today, weekday this week or date after that.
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
