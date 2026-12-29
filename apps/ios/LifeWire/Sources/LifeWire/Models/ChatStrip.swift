import Foundation
import Wire

// A draft card's chat strip (decision 82): Kit decides each line, the app draws it in its platform's look.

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

        /// Cuts `text` at each mention in `mentions`, matching the send's `mentionsAt` (`sources/shared/chat-takes.ts`).
        public static func runs(in text: String, mentions: [Mention]) -> [Self] {
            var runs: [Self] = []
            var from: String.Index = text.startIndex
            mentions: for mention in mentions {
                let needle: String = "@" + mention.name
                var at: Range<String.Index>? = text.range(of: needle, options: .literal, range: from..<text.endIndex)
                while let found = at, text.utf16.isWordUnit(at: found.upperBound) {
                    at = text.range(
                        of: needle, options: .literal, range: text.index(after: found.lowerBound)..<text.endIndex)
                }
                guard let at else { break mentions }
                if from < at.lowerBound {
                    runs.append(Self(text: String(text[from..<at.lowerBound]), isMention: false))
                }
                runs.append(Self(text: String(text[at]), isMention: true))
                from = at.upperBound
            }
            if from < text.endIndex { runs.append(Self(text: String(text[from...]), isMention: false)) }
            return runs
        }
    }

    /// A mail draft (it names his address); a chat's never does.
    public var isMail: Bool { from != nil }

    /// The last messages as the strip's lines, oldest first; group sender names show when 2+ others wrote.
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

    /// The draft's words cut at each mention it names (`mentionsAt`).
    public var textRuns: [TextRun] { bubbleWords.first.map { TextRun.runs(in: $0, mentions: mentions ?? []) } ?? [] }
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
    public var mailSheet: MailSheet? { draft?.mailSheet(isRecipientGuessed: isRecipientGuessed) }

    /// Drops a leading subject line (matching raw or `Re:`/`Fwd:`-stripped subject, or a single-line quote cut
    /// mid-subject at the server's 300 UTF-16-unit boundary) while preserving short legacy body-only quotes.
    fileprivate static func mailQuoteBody(_ text: String, subject: String?) -> String {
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

    fileprivate static func stripReplyPrefix(_ line: String) -> String {
        line.replacingOccurrences(
            of: #"^(?:(?:re|fwd|fw)\s*:\s*)+"#, with: "", options: [.regularExpression, .caseInsensitive])
    }
}

extension RequestForOwner.Draft.File {
    /// A photo shows as a picture, any other file as its name and size.
    public var isPhoto: Bool { mime?.hasPrefix("image/") ?? false }
}

/// Where a draft he sent stands, from proof only: `handed` and `confirmed` as each bubble goes; once ended, Life's
/// answer (`send.state`): `sent`, `partlySent`, `mayHaveGone`, or `notSent`. A bubble turns solid only once confirmed;
/// confirmed bubbles stay solid however the send ends. Never "delivered".
public enum DraftDelivery: Sendable, Equatable {
    case notSent, sent
    /// Unconfirmed end; the first `confirmed` bubbles were proved sent and stay solid.
    case mayHaveGone(confirmed: Int = 0)
    /// The first `bubbles` were handed to the app and `confirmed` were proved sent; only confirmed ones are solid.
    case handed(bubbles: Int, confirmed: Int = 0)
    /// The first `sent` of `of` bubbles went; the rest surely did not (Send answers the remainder).
    case partlySent(sent: Int, of: Int)

    public var isMayHaveGone: Bool {
        if case .mayHaveGone = self { true } else { false }
    }

    public init(_ state: ActionState<ActionProof>) {
        let confirmedStep = state.steps.first { $0.kind == .confirmed && $0.passedAt != nil }
        // Each bubble's `confirmed` names its `part` of `of`; a one-message send names none.
        let isAllConfirmed = confirmedStep.map { $0.detail["part"] == $0.detail["of"] } ?? false
        let confirmed = confirmedStep.map { $0.detail["part"].flatMap(Int.init) ?? 1 } ?? 0
        let handedAt = state.steps.first { $0.kind == .handed }?.passedAt
        switch state {
        case .succeeded(let proof, _): self = proof.isSent ? .sent : .notSent
        case .failed(let failure, _):
            if let stopped = failure.stopped {
                self =
                    stopped.remainder == nil
                    ? .mayHaveGone(confirmed: stopped.sent)
                    : .partlySent(sent: stopped.sent, of: stopped.of)
            } else {
                self =
                    isAllConfirmed
                    ? .sent
                    : failure.mayHaveHappened || failure.isSameTap ? .mayHaveGone(confirmed: confirmed) : .notSent
            }
        case .idle, .running:
            let bubbles = confirmed + (handedAt.map { $0 > confirmedStep?.passedAt ?? .distantPast } == true ? 1 : 0)
            self = isAllConfirmed ? .sent : bubbles > 0 ? .handed(bubbles: bubbles, confirmed: confirmed) : .notSent
        }
    }

    /// Shifts a remainder send's delivery by `priorConfirmed` bubbles already confirmed on earlier attempts, so
    /// bubbles 0..<priorConfirmed stay solid, new confirmations advance from `priorConfirmed`, and a second stop or
    /// uncertain end keeps the cumulative count.
    public func offset(by priorConfirmed: Int) -> Self {
        guard priorConfirmed > 0 else { return self }
        return switch self {
        case .notSent: .handed(bubbles: priorConfirmed, confirmed: priorConfirmed)
        case .sent: .sent
        case .mayHaveGone(let confirmed): .mayHaveGone(confirmed: priorConfirmed + confirmed)
        case .handed(let bubbles, let confirmed):
            .handed(bubbles: priorConfirmed + bubbles, confirmed: priorConfirmed + confirmed)
        case .partlySent(let sent, let of): .partlySent(sent: priorConfirmed + sent, of: priorConfirmed + of)
        }
    }

    /// Whether bubble `i` (from 0) is still a draft, dashed: solid only when `i < confirmed` or the whole send is `sent`.
    public func isDrafted(bubble i: Int) -> Bool {
        switch self {
        case .notSent: true
        case .handed(_, let confirmed): i >= confirmed
        case .partlySent(let sent, _): i >= sent
        case .mayHaveGone(let confirmed): i >= confirmed
        case .sent: false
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

extension RequestForOwner.Draft {
    /// Its mail sheet (`RequestForOwner.mailSheet`); nil for a chat's draft. `To` keeps the "~" of a guessed recipient.
    public func mailSheet(isRecipientGuessed: Bool) -> RequestForOwner.MailSheet? {
        let draft = self
        guard draft.isMail else { return nil }
        let lastRecent = draft.recent?.last
        let thread: RequestForOwner.MailSheet.Thread?
        if let quoted = draft.quoted {
            let quotedBody = RequestForOwner.mailQuoteBody(quoted.text, subject: quoted.subject)
            let recentBody = lastRecent?.text?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
            let text = quotedBody.count >= recentBody.count ? quotedBody : recentBody
            thread = RequestForOwner.MailSheet.Thread(
                sender: lastRecent?.sender.name ?? quoted.sender,
                at: lastRecent?.at, timeZone: lastRecent?.timeZone, text: text)
        } else {
            thread = lastRecent.map {
                RequestForOwner.MailSheet.Thread(
                    sender: $0.sender.name, at: $0.at, timeZone: $0.timeZone, text: $0.text ?? "")
            }
        }
        let fields: [(String, String?, Bool)] = [
            ("From", draft.from, false),
            ("To", DraftDestination.shownName(draft.to, isGuessed: isRecipientGuessed), false),
            ("Cc", draft.cc, false), ("Subject", draft.subject, true),
        ]
        return RequestForOwner.MailSheet(
            thread: thread,
            fields: fields.compactMap { label, value, isBold in
                value.map { RequestForOwner.MailSheet.Field(label: label, value: $0, isBold: isBold) }
            })
    }
}
