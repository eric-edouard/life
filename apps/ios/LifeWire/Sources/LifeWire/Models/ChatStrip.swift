import Foundation
import Wire

// A draft card's chat strip (decision 82): the chat's head, its last messages as Life stamped them when the card was
// asked, then the draft. Kit decides what each line is; the app only draws it in its platform's look. What a draft
// does (a reply, a reaction, mentions, a file) comes from the draft's own fields, which Life refused when its chat
// can't take them: never from a list of networks.

extension RequestForOwner {
    /// A draft card's chat as the card heads it (`draftHeadOf`): the network in words, the chat's name.
    public struct Head: Decodable, Sendable, Equatable {
        public let network: String
        public let name: String
    }
}

/// What a message's file is (`fileKindOf`, `memory/message-files.ts`).
public enum FileKind: String, UnknownTolerant, Sendable {
    case photo, video, audio, pdf, document
    case unknown
}

extension RequestForOwner.Draft {
    /// One of the chat's last messages before the card was asked (`RecentMessage`, `memory/draft.ts`).
    public struct Recent: Decodable, Sendable, Equatable {
        public struct File: Decodable, Sendable, Equatable {
            public let kind: FileKind
            public let name: String
            /// Absent when the file is not on the Mac.
            public let size: Int?
            /// Sealed chat attachment token, minted when the card is read.
            public var token: String?
        }
        public var id: String?
        public let at: Date
        public var timeZone: String?
        public let sender: Party
        public let text: String?
        public let file: File?
    }

    /// One line of the strip above the draft: one of the chat's last messages.
    public struct ChatLine: Sendable, Equatable {
        /// A group's sender over the first bubble of their run: their first name, and which sender colour it takes.
        public struct Sender: Sendable, Equatable {
            public let name: String
            public let tone: Int
        }
        public let text: String?
        public let file: Recent.File?
        public let isMine: Bool
        public let sender: Sender?
        /// When it was written: the time on its bubble.
        public let at: Date
        public var timeZone: String?
        /// The day it opens, only when it is not the day of the line before.
        public let newDay: Date?
    }

    /// A stretch of the draft's words: a mention it names (`@Name`) is drawn the platform's way, never as plain text.
    public struct TextRun: Sendable, Equatable {
        public let text: String
        public let isMention: Bool
    }

    /// A mail draft (it names his address); a chat's never does.
    public var isMail: Bool { from != nil }

    /// The last messages as the strip's lines, oldest first, each where it was: a reply's or a reaction's message is
    /// never placed among them, since nothing on the wire proves which one it is (no ids on `recent`); it shows apart,
    /// as Life stamped it (`quoted`). A group's sender names show when two or more people besides him wrote.
    /// ponytail: the wire has no `members`, so a group where one person wrote lately shows no names.
    public func chatLines(calendar: Calendar) -> [ChatLine] {
        let messages = recent ?? []
        let others = Set(messages.filter { !$0.isOwner }.map(\.senderRef))
        let places = ChatRuns.of(messages, gap: nil, showsNames: others.count > 1, calendar: calendar)
        return zip(messages, places).map { message, place in
            let name = message.sender.name
            return ChatLine(
                text: message.text, file: message.file, isMine: message.isOwner,
                sender: place.senderTone.map {
                    ChatLine.Sender(name: name.split(separator: " ").first.map(String.init) ?? name, tone: $0)
                },
                at: message.at, timeZone: message.timeZone, newDay: place.newDay)
        }
    }

    /// The draft's words cut at each mention it names, found as the send finds them (`mentionsAt`,
    /// `sources/matrix/matrix-content.ts`): in order, each after the one before, code unit for code unit as JavaScript's `indexOf`
    /// (`.literal`: a decomposed `é` is not `é`), a name only whole (`@Ann` isn't in `@Anna`); a mention not found ends
    /// the search.
    public var textRuns: [TextRun] {
        guard let text = bubbleWords.first else { return [] }
        var runs: [TextRun] = []
        var from = text.startIndex
        mentions: for mention in mentions ?? [] {
            var at = text.range(of: "@" + mention.name, options: .literal, range: from..<text.endIndex)
            while let found = at, text.utf16.isWordUnit(at: found.upperBound) {
                let after = text.index(after: found.lowerBound)
                at = text.range(of: "@" + mention.name, options: .literal, range: after..<text.endIndex)
            }
            guard let at else { break mentions }
            if from < at.lowerBound { runs.append(TextRun(text: String(text[from..<at.lowerBound]), isMention: false)) }
            runs.append(TextRun(text: String(text[at]), isMention: true))
            from = at.upperBound
        }
        if from < text.endIndex { runs.append(TextRun(text: String(text[from...]), isMention: false)) }
        return runs
    }
}

extension String.UTF16View {
    /// Whether the code unit at `index` is a letter, a number or `_`, as the send's `WORD_CHAR` tests the one UTF-16 unit
    /// after a name: half of a pair (a letter beyond the BMP) is none, so `@Ann𠮷` holds a whole `@Ann`.
    fileprivate func isWordUnit(at index: String.Index) -> Bool {
        guard index < endIndex, let scalar = Unicode.Scalar(self[index]) else { return false }
        switch scalar.properties.generalCategory {
        case .uppercaseLetter, .lowercaseLetter, .titlecaseLetter, .modifierLetter, .otherLetter, .decimalNumber,
            .letterNumber, .otherNumber:
            return true
        default: return scalar == "_"
        }
    }
}

extension RequestForOwner {
    /// The chat page its chat draft goes into (`chat:<channel>|<chat>`), what the card's head and "See full chat" open;
    /// nil for mail or a chat Life hasn't named.
    public var chatPage: ChatPageTarget? {
        guard let draft, !draft.isMail, let channel = draft.channel, let chat = networkIdentity?.chat else {
            return nil
        }
        return .chat(ChatRef(source: channel, key: chat))
    }

    /// A mail draft as its card shows it: the thread's message it answers on one line, then every field the send uses.
    public struct MailSheet: Sendable, Equatable {
        public struct Thread: Sendable, Equatable {
            public let sender: String
            /// When it was written; nil from a card asked before `recent`, which has only the stamped quote.
            public let at: Date?
            public var timeZone: String?
            public let text: String
        }
        public struct Field: Sendable, Equatable {
            public let label: String
            public let value: String
            public let isBold: Bool
        }
        public let thread: Thread?
        public let fields: [Field]
    }

    /// Its mail sheet; nil for a chat's draft. Strips a repeated subject prefix from `draft.quoted` and keeps
    /// whichever of the stored quote body or `recent` preview carries more body text (preserving `recent`'s timestamp
    /// and time zone); `To` keeps the "~" of a recipient Life only guesses; `Cc` shows only when set.
    public var mailSheet: MailSheet? {
        guard let draft, draft.isMail else { return nil }
        let lastRecent = draft.recent?.last
        let thread: MailSheet.Thread?
        if let quoted = draft.quoted {
            let quotedBody = Self.mailQuoteBody(quoted.text, subject: quoted.subject)
            let recentBody = lastRecent?.text?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
            let text = quotedBody.count >= recentBody.count ? quotedBody : recentBody
            thread = MailSheet.Thread(
                sender: lastRecent?.sender.name ?? quoted.sender,
                at: lastRecent?.at, timeZone: lastRecent?.timeZone, text: text)
        } else {
            thread = lastRecent.map {
                MailSheet.Thread(sender: $0.sender.name, at: $0.at, timeZone: $0.timeZone, text: $0.text ?? "")
            }
        }
        let fields: [(String, String?, Bool)] = [
            ("From", draft.from, false), ("To", (isRecipientGuessed ? "~ " : "") + draft.to, false),
            ("Cc", draft.cc, false), ("Subject", draft.subject, true),
        ]
        return MailSheet(
            thread: thread,
            fields: fields.compactMap { label, value, isBold in
                value.map { MailSheet.Field(label: label, value: $0, isBold: isBold) }
            })
    }

    /// Drops a leading subject line (matching raw or `Re:`/`Fwd:`-stripped subject, or a single-line quote cut
    /// mid-subject at the server's 300 UTF-16-unit boundary) while preserving short legacy body-only quotes.
    private static func mailQuoteBody(_ text: String, subject: String?) -> String {
        let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard let subject = subject?.trimmingCharacters(in: .whitespacesAndNewlines), !subject.isEmpty else {
            return trimmed
        }
        let lines = trimmed.split(separator: "\n", omittingEmptySubsequences: false).map(String.init)
        guard let first = lines.first else { return "" }
        let firstTrimmed = first.trimmingCharacters(in: .whitespaces)
        let strippedFirst = stripReplyPrefix(firstTrimmed)
        let strippedSubject = stripReplyPrefix(subject)
        let clipped = strippedFirst.trimmingCharacters(in: CharacterSet(charactersIn: "…"))
        let isClippedAtServerCutoff = lines.count == 1 && text.utf16.count >= 300
        let isSubjectLine =
            firstTrimmed == subject
            || strippedFirst == strippedSubject
            || (isClippedAtServerCutoff && !clipped.isEmpty && strippedSubject.hasPrefix(clipped))
        guard isSubjectLine else { return trimmed }
        return lines.dropFirst().joined(separator: "\n").trimmingCharacters(in: .whitespacesAndNewlines)
    }

    private static func stripReplyPrefix(_ line: String) -> String {
        line.replacingOccurrences(
            of: #"^(?:(?:re|fwd|fw)\s*:\s*)+"#, with: "", options: [.regularExpression, .caseInsensitive])
    }
}

extension RequestForOwner.Draft.File {
    /// A photo shows as a picture, any other file as its name and size.
    public var isPhoto: Bool { mime?.hasPrefix("image/") ?? false }
}

/// Where a draft he sent stands, as its bubbles show it in place of "Not sent", from proof only: while it runs, the
/// send's own steps (`sendStepsOf`), `handed` one tick and its last bubble `confirmed` (Life saw it in the chat) two,
/// a run's bubbles going solid one by one as each is handed (each `confirmed` names its `part`);
/// once it ended, Life's answer (`send.state`): sent, two; a run of bubbles that stopped partway, `partlySent` (its
/// first `sent` went, the rest did not) or, when the next may have gone, may have gone; an answer that sent nothing
/// (`send` absent), none; a call that never gave its answer, may have gone, unless the last bubble's `confirmed` had
/// already come: then it is sent. Never "delivered": no source reports the other side's receipt.
public enum DraftDelivery: Sendable, Equatable {
    case notSent, sent, mayHaveGone
    /// The first `bubbles` were handed to the app (they may have gone), the rest not yet; none confirmed as a whole.
    case handed(bubbles: Int)
    /// The first `sent` of `of` bubbles went; the rest surely did not (Try again sends them).
    case partlySent(sent: Int, of: Int)

    public init(_ state: ActionState<ActionProof>) {
        let isAllConfirmed = state.steps.contains { step in
            // Each bubble's `confirmed` names its `part` of `of`; a one-message send names none.
            step.kind == .confirmed && step.passedAt != nil && step.detail["part"] == step.detail["of"]
        }
        // A run's `handed` and `confirmed` are each one step, holding their latest bubble's: bubbles up to the last
        // confirmed `part`, and one more when `handed` passed since (the next bubble is on its way).
        let confirmedStep = state.steps.first { $0.kind == .confirmed && $0.passedAt != nil }
        let confirmed = confirmedStep.map { $0.detail["part"].flatMap(Int.init) ?? 1 } ?? 0
        let handedAt = state.steps.first { $0.kind == .handed }?.passedAt
        switch state {
        case .succeeded(let proof, _): self = proof.isSent ? .sent : .notSent
        case .failed(let failure, _):
            if let stopped = failure.stopped {
                self = stopped.remainder == nil ? .mayHaveGone : .partlySent(sent: stopped.sent, of: stopped.of)
            } else {
                self =
                    isAllConfirmed ? .sent : failure.mayHaveHappened || failure.isSameTap ? .mayHaveGone : .notSent
            }
        case .idle, .running:
            let bubbles = confirmed + (handedAt.map { $0 > confirmedStep?.passedAt ?? .distantPast } == true ? 1 : 0)
            self = isAllConfirmed ? .sent : bubbles > 0 ? .handed(bubbles: bubbles) : .notSent
        }
    }

    /// Whether bubble `i` (from 0) is still a draft, dashed: not yet handed to the app. Once it may have gone it is
    /// drawn solid, as the app may show it; of a run that stopped, only the bubbles that went.
    public func isDrafted(bubble i: Int) -> Bool {
        switch self {
        case .notSent: true
        case .handed(let bubbles): i >= bubbles
        case .partlySent(let sent, _): i >= sent
        case .sent, .mayHaveGone: false
        }
    }
}

extension DraftDelivery {
    /// A send that ended, in one word for its result screen and its notification: the bubble's, so they never differ.
    public var word: String {
        switch self {
        case .sent: "Sent."
        case .mayHaveGone: "May have gone."
        case .partlySent(let sent, let of): "\(sent) of \(of) sent."
        case .notSent, .handed: "Not sent."
        }
    }
}

extension ActionState where Proof == ActionProof {
    /// Whether his tap went through: a send (`isSend`) only once its chat shows it `sent` (Life's answer may be lost),
    /// so an edit or undo sharing the card's action never flashes `✓ Sent`; an answer once Life took it, unless it
    /// leaves the card open (a look that saw nothing sure, read and tapped again).
    public func isConfirmed(isSend: Bool) -> Bool {
        if isSend { return DraftDelivery(self) == .sent }
        guard case .succeeded(let proof, _) = self else { return false }
        if case .answered(let result) = proof { return !result.leavesOpen }
        return true
    }
}

extension ActionProof {
    /// Life's answer says the draft was sent.
    public var isSent: Bool {
        if case .answered(let result) = self { return result.send?.state == .sent }
        return false
    }
}

extension RequestForOwner.Draft.Recent: RunItem {
    public var senderRef: String { sender.ref }
    public var isOwner: Bool { sender.isOwner }
}
