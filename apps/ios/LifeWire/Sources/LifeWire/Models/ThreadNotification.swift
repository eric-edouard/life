import Foundation
import Wire

/// A spoken/thread notification rewritten locally on the phone from an authenticated
/// `read_life_conversation(pushId:)` response. Zero owner text ever leaves through APNs or the push relay.
public struct ThreadNotification: Sendable, Equatable {
    /// The APNs category every thread push carries (`ALERTS`, `apps/push-relay/apns-request.ts`).
    public static let category = "life.thread"
    public static let endedCategory = "life.thread.ended"
    public static let reply = "life.thread.reply"
    public static let stop = "life.thread.stop"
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
        let failedTitle: String = "Life couldn’t do what you asked"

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
            return Self(
                kind: "thread.answered", entryId: entry.id, title: "Life", body: preview,
                answer: AnswerPart.kept(of: answer))
        }
        if let error = entry.error?.wordsOrNil {
            return Self(
                kind: "thread.failed", entryId: entry.id, title: failedTitle, body: clipped(error, to: previewLimit))
        }
        if let shared = sharedReply, let answer = shared.answer?.wordsOrNil {
            let clean: String = plainPreview(of: answer)
            let preview: String =
                clean.isEmpty
                ? handedSummary(of: shared) ?? "Tap to read the answer." : clipped(clean, to: previewLimit)
            return Self(
                kind: "thread.answered", entryId: entry.id, title: "Life", body: preview,
                answer: AnswerPart.kept(of: answer), holderId: shared.id)
        }
        if kind == "thread.failed" {
            return Self(kind: "thread.failed", entryId: entry.id, title: failedTitle, body: "Tap to see why.")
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

    /// Strips fenced blocks and lightweight Markdown markers for crisp lock-screen display.
    internal static func plainPreview(of markdown: String) -> String {
        var lines: [String] = []
        var inFence: Bool = false
        for raw in markdown.split(separator: "\n", omittingEmptySubsequences: false) {
            let trimmed: String = raw.trimmingCharacters(in: .whitespaces)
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
