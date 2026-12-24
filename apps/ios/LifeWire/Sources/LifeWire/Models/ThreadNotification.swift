import Foundation
import UserNotifications
import Wire

/// A spoken/thread notification rewritten locally on the phone from an authenticated
/// `read_life_conversation(pushId:)` response. Zero owner text ever leaves through APNs or the push relay.
public struct ThreadNotification: Sendable, Equatable {
    /// The APNs category every thread push carries (`ALERTS`, `apps/push-relay/apns-request.ts`).
    public static let category = "life.thread"
    public static let endedCategory = "life.thread.ended"
    public static let reply = "life.thread.reply"
    public static let stop = "life.thread.stop"
    /// Open Life, beside an ended answer's Reply (`endedActions`).
    public static let open = "life.thread.open"
    /// A reminder's ring: Done, Later and Reply.
    public static let reminderCategory = "life.reminder"
    public static let done = "life.reminder.done"
    public static let later = "life.reminder.later"
    /// Where the service extension keeps the ring a notification shows (JSON), so its Done answers that ring and no other.
    public static let reminderKey = "reminder"
    /// Fixed identifier and routing payload for the instant local "On it." wake notification, shared with
    /// `NotificationService` so a real `thread.*` APNs push clears it even while the phone is locked.
    public static let localWakeId = "life.hey-life.local"
    public static let localWakeUserInfo: [String: String] = ["kind": "thread.heard"]
    public enum Action: Sendable, Equatable {
        /// His typed words; `about`, the reminder they answer, for when its entry can't be read.
        case reply(String, about: String? = nil)
        case stop
        case reminder(ReminderAnswer)
        /// One of a question's answers, tapped on the answer's notification.
        case answer(TappedAnswer)
    }

    /// The ring kept on a reminder's notification, else nil.
    public static func reminder(in userInfo: [AnyHashable: Any]) -> ThreadWireEntry.Reminder? {
        guard let text = userInfo[reminderKey] as? String else { return nil }
        do {
            return try JSONDecoder.json().decode(ThreadWireEntry.Reminder.self, from: Data(text.utf8))
        } catch {
            return nil
        }
    }

    public static func replyScreen(for entry: ThreadWireEntry) -> MainSessionScreen {
        let result = entry.answer?.wordsOrNil ?? entry.error?.wordsOrNil ?? entry.handed.first?.title
        return MainSessionScreen(tab: "thread", title: replyTitle(entry: entry.id, words: entry.words, result: result))
    }

    /// Names the entry his words reply to, from its notification or its Reply button.
    public static func replyTitle(entry: Int, words: String?, result: String?) -> String {
        // The screen title is context, separate from his words. Leave room for both sides in 500 UTF-16 units.
        func excerpt(_ text: String) -> String {
            String(decoding: text.utf16.prefix(220), as: UTF16.self)
        }
        let question = words?.wordsOrNil.map { "Ask: " + excerpt($0) }
        let context = [question, result?.wordsOrNil.map { "Life: " + excerpt($0) }].compactMap { $0 }.joined(
            separator: " · ")
        return "Reply to #\(entry) · \(context)"
    }

    /// Where the service extension stores the matched `thread_entry.id` for immediate reveal on tap.
    public static let entryIdKey: String = "threadEntryId"
    /// The entry that holds the words, when his ask was answered inside another's reply: a deletion of that one takes
    /// this notification too.
    public static let holderKey = "threadHolderId"
    /// The answer as its expanded view draws it (`AnswerPart.kept`): that view reads nothing from Life.
    public static let answerKey = "threadAnswer"
    /// The screen title a tapped answer goes with, the chat's own for the same tap: kept so "9:12" never arrives
    /// without what it answers.
    public static let askTitleKey = "threadAskTitle"
    /// Before the answer's own words, in the identifier of its button.
    public static let answerPrefix = "life.thread.answer:"
    private static let previewLimit: Int = 180
    private static let askSnippetLimit: Int = 110

    public let kind: String
    public let entryId: Int
    public let title: String
    public let body: String
    /// The ring it shows, as `reminder(in:)` reads it back; nil for anything but a reminder.
    public var reminder: String?
    /// The answer kept to be drawn whole; nil for a failure, a receipt or a reminder.
    public var answer: String?
    /// The entry it came from, when that is not `entryId`.
    public var holderId: Int?
    /// Set when the answer asks one question its buttons can answer (`askTitleKey`).
    public var askTitle: String?

    static let failedTitle: String = "Life couldn’t finish this"
    static let failedBody: String = "Open Life to see what happened."
    private static let titleLimit: Int = 60

    /// A failure in its own words: its first sentence is the title when it is short and more follows, else the general
    /// title stands over the whole reason.
    private static func failure(_ reason: String) -> (title: String, body: String) {
        let whole = clipped(reason, to: previewLimit)
        guard let stop = whole.range(of: ". "), !whole[..<stop.lowerBound].contains("\n") else {
            return (failedTitle, whole)
        }
        let first = String(whole[..<stop.lowerBound])
        let rest = whole[stop.upperBound...].trimmingCharacters(in: .whitespacesAndNewlines)
        guard !first.isEmpty, first.count <= titleLimit, !rest.isEmpty else { return (failedTitle, whole) }
        return (first, rest)
    }

    /// The category an answered or failed push shows under, whatever becomes of its read: the receipt it takes the place
    /// of offers Stop, and nothing runs any more. Nil keeps the push's own.
    public static func category(ofPush kind: String?) -> String? {
        kind == "thread.answered" || kind == "thread.failed" ? endedCategory : nil
    }

    /// Whether the thread notification holding `userInfo` shows one of these entries, by itself or by the answer it
    /// shares.
    public static func shows(anyOf entries: Set<Int>, in userInfo: [AnyHashable: Any]) -> Bool {
        guard (userInfo["kind"] as? String)?.hasPrefix("thread.") == true else { return false }
        return [entryIdKey, holderKey].contains { key in (userInfo[key] as? Int).map(entries.contains) == true }
    }

    /// Builds a private local preview for `kind` (`thread.heard`, `thread.answered`, `thread.failed`)
    /// from the authenticated `ThreadRead` returned for `pushId`. Returns `nil` when no matching entry exists.
    public static func of(kind: String?, read: ThreadRead) -> Self? {
        let matched: ThreadWireEntry? =
            if let matchedId = read.matchedEntryId { read.entries.first { $0.id == matchedId } } else {
                read.entries.first { $0.follows == nil } ?? read.entries.first
            }
        guard let entry = matched else { return nil }
        let sharedReply: ThreadWireEntry? = entry.replyEntry.flatMap { id in read.entries.first { $0.id == id } }

        if let reminder = entry.reminder {
            let said = entry.answer ?? ""
            let rest = said.hasPrefix(reminder.title) ? String(said.dropFirst(reminder.title.count)) : said
            let encoded: String?
            do {
                encoded = String(bytes: try JSONEncoder().encode(reminder), encoding: .utf8)
            } catch {
                encoded = nil
            }
            return Self(
                kind: "thread.answered", entryId: entry.id, title: reminder.title,
                body: clipped(plainPreview(of: rest), to: previewLimit),
                reminder: encoded)
        }

        // Direct answer or own error always takes precedence over a shared steered reply.
        if let answer = entry.answer?.wordsOrNil {
            let clean: String = plainPreview(of: answer)
            let preview: String =
                clean.isEmpty ? handedSummary(of: entry) ?? "Tap to read the answer." : clipped(clean, to: previewLimit)
            return answered(entry.id, answer: answer, preview: preview, holder: entry)
        }
        if let error = entry.error?.wordsOrNil {
            let said = failure(error)
            return Self(kind: "thread.failed", entryId: entry.id, title: said.title, body: said.body)
        }
        if let shared = sharedReply, let answer = shared.answer?.wordsOrNil {
            let clean: String = plainPreview(of: answer)
            let preview: String =
                clean.isEmpty
                ? handedSummary(of: shared) ?? "Tap to read the answer." : clipped(clean, to: previewLimit)
            var notification = answered(entry.id, answer: answer, preview: preview, holder: shared)
            notification.holderId = shared.id
            return notification
        }
        if kind == "thread.failed" {
            return Self(kind: "thread.failed", entryId: entry.id, title: Self.failedTitle, body: Self.failedBody)
        }
        if let progress = entry.progress {
            return Self(
                kind: "thread.heard", entryId: entry.id, title: "Life heard you",
                body: clipped("\(progress.verb) \(progress.what)", to: previewLimit))
        }
        if let words = entry.words?.wordsOrNil {
            return Self(
                kind: "thread.heard", entryId: entry.id, title: "Life heard you",
                body: "“\(clipped(words, to: askSnippetLimit))”")
        }
        return Self(kind: "thread.heard", entryId: entry.id, title: "Life heard you", body: "On it.")
    }

    /// Life's answer, `holder` the entry that has its words. One that asks shows the question, not its first words.
    private static func answered(_ id: Int, answer: String, preview: String, holder: ThreadWireEntry) -> Self {
        let asked = asked(in: answer)
        let question = asked.flatMap { $0.questions.first?.question ?? $0.lead?.components(separatedBy: "\n\n").last }
        let words = question.map(plainPreview(of:)).flatMap { $0.isEmpty ? nil : clipped($0, to: previewLimit) }
        var notification = Self(
            kind: "thread.answered", entryId: id, title: "Life", body: words ?? preview,
            answer: AnswerPart.kept(of: answer))
        if askable(in: answer) != nil {
            notification.askTitle = replyTitle(
                entry: holder.id, words: holder.words, result: asked?.lead.map { String($0.suffix(200)) })
        }
        return notification
    }

    /// The questions `answer` asks, and the words that led in to them.
    private static func asked(in answer: String) -> (questions: [LifeBlock.Question], lead: String?)? {
        var lead: String?
        for part in AnswerPart.parts(of: answer) {
            if case .block(.questions(let questions)) = part { return (questions, lead) }
            if case .markdown(let text) = part { lead = text }
        }
        return nil
    }

    /// The question of `answer` that buttons can answer: asked alone, one pick, two to four answers.
    public static func askable(in answer: String) -> LifeBlock.Question? {
        guard let questions = asked(in: answer)?.questions, questions.count == 1, let question = questions.first,
            !question.isSeveral, (2...4).contains(question.answers.count)
        else { return nil }
        return question
    }

    /// Reply: opens Life on his words.
    public static func replyAction(titled title: String) -> UNTextInputNotificationAction {
        UNTextInputNotificationAction(
            identifier: reply, title: title, options: [.authenticationRequired, .foreground],
            textInputButtonTitle: "Send", textInputPlaceholder: "Reply to Life")
    }

    /// An ended answer's two buttons: its category's, and set again by the expanded view. iOS opens the keyboard over the
    /// expanded answer when the text reply is only the category's.
    public static func endedActions(openTitle: String) -> [UNNotificationAction] {
        [
            replyAction(titled: "Reply…"),
            UNNotificationAction(identifier: open, title: openTitle, options: [.foreground]),
        ]
    }

    /// The expanded answer's buttons when it asks one question (Life's own pick first, then Reply… when there is room);
    /// nil otherwise, and the category's stay.
    public static func expandedActions(userInfo: [AnyHashable: Any]) -> [UNNotificationAction]? {
        guard userInfo[askTitleKey] != nil, let answer = userInfo[answerKey] as? String,
            let question = askable(in: answer)
        else { return nil }
        let buttons = question.answers.map {
            UNNotificationAction(
                identifier: answerPrefix + $0.answer, title: $0.answer, options: [.authenticationRequired])
        }
        return buttons + (buttons.count < 4 ? [replyAction(titled: "Reply…")] : [])
    }

    /// His answer tapped on a notification: what the ask needs, with no read of Life, and what replaces the
    /// notification. Kept on the ask until Life has it (`ThreadEntry.tapped`).
    public struct TappedAnswer: Codable, Sendable, Equatable {
        /// The notification's identifier and thread, to replace it.
        public let notification, thread: String
        /// The answer's words, his ask.
        public let words: String
        /// The entry that asks.
        public let holder: Int
        /// The ask's screen title (`askTitleKey`).
        public let title: String
        public let pushId: String
        public let life, client: String?

        /// Nil unless `action` is one of the answers to the question `request` kept.
        public init?(_ action: String, on request: UNNotificationRequest) {
            let info = request.content.userInfo
            guard action.hasPrefix(answerPrefix), (info["kind"] as? String)?.hasPrefix("thread.") == true,
                let answer = info[answerKey] as? String, let question = askable(in: answer),
                let holder = info[holderKey] as? Int ?? info[entryIdKey] as? Int,
                let title = info[askTitleKey] as? String, let pushId = info["pushId"] as? String
            else { return nil }
            let words = String(action.dropFirst(answerPrefix.count))
            guard question.answers.contains(where: { $0.answer == words }) else { return nil }
            (notification, thread) = (request.identifier, request.content.threadIdentifier)
            (self.words, self.holder, self.title, self.pushId) = (words, holder, title, pushId)
            life = info[OwnerRequestNotification.lifeKey] as? String
            client = info[OwnerRequestNotification.pairingKey] as? String
        }

        /// What the replacement keeps: enough to open the exchange and to go with it when he deletes it.
        public var userInfo: [String: Any] {
            var info: [String: Any] = ["kind": "thread.answered", "pushId": pushId, entryIdKey: holder]
            info[OwnerRequestNotification.lifeKey] = life
            info[OwnerRequestNotification.pairingKey] = client
            return info
        }

        /// The replacement's title and body; nil when nothing is left to say and the notification goes.
        public func said(_ standing: Standing) -> (title: String, body: String)? {
            switch standing {
            case .received: ("Life has your answer", words)
            case .notSent: ("Not sent yet", "Open Life to send it.")
            case .closed: ("That question is closed", "Open Life to see it.")
            case .failed: (ThreadNotification.failedTitle, "Open Life to see it.")
            case .alreadyAnswered: ("You already answered in Life", "Open Life to see it.")
            case .stopped: nil
            }
        }

        /// Puts where his answer stands in its notification's place: silent, without buttons. One he stopped goes.
        @preconcurrency @MainActor public func replace(
            on center: some DeliveredNotifications, as standing: Standing, marking: [String: Any]
        ) async {
            guard let said = said(standing) else {
                center.removeDeliveredNotifications(withIdentifiers: [notification])
                return
            }
            let content = UNMutableNotificationContent()
            (content.title, content.body) = said
            content.userInfo = userInfo.merging(marking) { $1 }
            content.threadIdentifier = thread
            content.interruptionLevel = .passive
            await withCheckedContinuation { added in
                center.add(UNNotificationRequest(identifier: notification, content: content, trigger: nil)) { _ in
                    added.resume()
                }
            }
        }
    }

    /// Where a tapped answer stands.
    public enum Standing: Sendable, Equatable { case received, notSent, closed, alreadyAnswered, stopped, failed }

    /// Strips fenced blocks and lightweight Markdown markers for crisp lock-screen display.
    internal static func plainPreview(of markdown: String) -> String {
        var lines: [String] = []
        var inFence: Bool = false
        for raw in markdown.split(separator: "\n", omittingEmptySubsequences: false) {
            let trimmed: String = raw.trimmingCharacters(in: .whitespaces)
            // A table's pipes say nothing on a banner.
            if trimmed.hasPrefix("|") { continue }
            if trimmed.hasPrefix("```") {
                inFence.toggle()
                continue
            }
            if inFence || trimmed.isEmpty { continue }
            var text: String = trimmed
            // Convert `[label](url)` -> `label`
            while let openBracket = text.firstIndex(of: "["),
                let closeBracket = text[openBracket...].firstIndex(of: "]"),
                text.index(after: closeBracket) < text.endIndex,
                text[text.index(after: closeBracket)] == "(",
                let closeParen = text[text.index(after: closeBracket)...].firstIndex(of: ")")
            {
                let label: String = .init(text[text.index(after: openBracket)..<closeBracket])
                text.replaceSubrange(openBracket...closeParen, with: label)
            }
            text = text.replacingOccurrences(of: "**", with: "").replacingOccurrences(of: "__", with: "")
                .replacingOccurrences(of: "`", with: "")
            while text.hasPrefix("#") || text.hasPrefix(">") || text.hasPrefix("- ") || text.hasPrefix("* ") {
                text.removeFirst(text.hasPrefix("- ") || text.hasPrefix("* ") ? 2 : 1)
                text = text.trimmingCharacters(in: .whitespaces)
            }
            if !text.isEmpty { lines.append(text) }
        }
        return lines.joined(separator: " ").split(whereSeparator: \.isWhitespace).joined(separator: " ")
    }

    private static func handedSummary(of entry: ThreadWireEntry) -> String? {
        guard let work = entry.handed.first else { return nil }
        guard work.running != true, let status = work.matterStatus, !status.isEmpty else { return work.title }
        return "\(work.title) (\(status.replacingOccurrences(of: "_", with: " ")))"
    }

    private static func clipped(_ text: String, to limit: Int) -> String {
        let trimmed: String = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard trimmed.count > limit else { return trimmed }
        return String(trimmed.prefix(max(1, limit - 1))).trimmingCharacters(in: .whitespacesAndNewlines) + "…"
    }
}

/// iOS's notification center, as far as replacing a tapped answer's notification needs it.
public protocol DeliveredNotifications {
    func add(_ request: UNNotificationRequest, withCompletionHandler done: (@Sendable ((any Error)?) -> Void)?)
    func removeDeliveredNotifications(withIdentifiers identifiers: [String])
}

extension UNUserNotificationCenter: DeliveredNotifications {}
