import Foundation
import Glance
import LifeCache
import LifeReadState
import LifeTransport
import LifeWire
import Observation
import Wire

extension LifeThread {
    /// Takes `read_life_conversation`'s open questions, from a read of the newest page.
    public func setOpenQuestions(_ entries: Set<Int>?) {
        if let entries { openQuestions = entries }
    }
    /// The key of any other tap on words Life wrote: its start says so to Life, which takes such words as what he picked,
    /// never as his ask to send or delete (`isQuestionAskKey` on the server). No entry's key.
    public static func tapKey() -> String { QuestionReply.tapKey() }
    /// The key for asking `entry`'s words again: a tap stays a tap, an answer the next reply to its questions.
    func keyAgain(for entry: ThreadEntry) -> String {
        let key = pending.first { $0.id == entry.id }?.key ?? wire.first { $0.id == entry.entry }?.askKey
        if let answered = QuestionReply.parse(key)?.entry { return nextReplyKey(to: answered) }
        return QuestionReply.isTap(key) ? Self.tapKey() : UUID().uuidString
    }
    /// Whether `record` holds this very ask. Two phones may give one reply number other words: those are the other
    /// phone's answer. A record with no words was deleted.
    static func isSameAsk(_ ask: ThreadEntry, _ record: ThreadWireEntry) -> Bool {
        if ask.pressId != nil || record.pressId != nil { return ask.pressId == record.pressId }
        return record.askKey == ask.key
            && (!QuestionReply.isTap(ask.key) || record.words?.isEmpty != false || record.words == ask.words)
    }

    /// The questions of `entry`'s answer as they stand, however much was said since. One stays open until he answers it or
    /// a later answer of Life's settles it. One closed with nothing to show for it is left out.
    public func questions(in entry: ThreadEntry) -> [AskedQuestion] {
        guard entry.phase == .answered, let number = entry.entry else { return [] }
        let asked = askedQuestions(in: entry)
        guard !asked.isEmpty else { return [] }
        let answered = answersGiven(to: number, asked: asked)
        let settled = entries.filter { ($0.entry ?? 0) > number }
            .flatMap { LifeBlock.settledQuestions(in: $0.answer ?? "") }.filter { $0.entry == number }
        // Life still holds it open, or its answer landed here and no read holds it yet.
        let mayWait = openQuestions.contains(number) || pending.contains { $0.entry == number }
        return asked.enumerated().compactMap { at, question in
            let given = answered[at]
            let state: AskedQuestion.State
            let delivery: AskedQuestion.Delivery
            if reopenedQuestions[number]?.contains(at) == true {
                (state, delivery) = (.open, .settled)
            } else if let given {
                (state, delivery) = (.answered(given.words), given.delivery)
            } else if let how = settled.last(where: { settled in
                asked.count == 1 || settled.name.map { $0.lowercased() == question.name?.lowercased() } ?? true
            }) {
                (state, delivery) = (.settled(how: how.how), .settled)
            } else if mayWait {
                (state, delivery) = (.open, .settled)
            } else {
                return nil
            }
            return AskedQuestion(
                id: at, question: question, state: state, delivery: delivery,
                picked: given?.words, isAlone: asked.count == 1)
        }
    }

    private struct QuestionReplyRecord {
        let reply: Int
        let words: String
        let delivery: AskedQuestion.Delivery
    }

    /// His answers to entry `number`'s questions that went to Life, the last to each with its delivery standing.
    private func answersGiven(
        to number: Int, asked: [LifeBlock.Question]
    ) -> [Int: (words: String, delivery: AskedQuestion.Delivery)] {
        questionReplies(to: number).reduce(into: [:]) { answers, reply in
            for (at, words) in QuestionReply.answers(in: reply.words, to: asked) {
                answers[at] = (words, reply.delivery)
            }
        }
    }

    private func askedQuestions(in entry: ThreadEntry) -> [LifeBlock.Question] {
        for case .block(.questions(let asked)) in parts(of: entry) { return asked }
        return []
    }

    private func delivery(forSharedReply shared: Int?, own: AskedQuestion.Delivery) -> AskedQuestion.Delivery {
        guard let shared, let owner = entries.first(where: { $0.entry == shared }) else { return own }
        return switch owner.phase {
        case .sending: .working(owner.id)
        case .waiting: .waiting
        case .answered: .settled
        case .failed, .stopped: .failed
        }
    }

    /// His replies to entry `number`'s questions, first to last; not one he let go of before Life got it.
    func questionReplies(to number: Int) -> [QuestionReplyRecord] {
        let activePending = pending.filter { $0.phase != .stopped || $0.entry != nil }
        let heldIDs = Set(activePending.compactMap(\.entry))
        let wireRecords: [QuestionReplyRecord] = wire.compactMap { w in
            guard !heldIDs.contains(w.id), !retried.contains(w.id),
                !activePending.contains(where: { isTheAsk($0, w) }),
                let parsed = QuestionReply.parse(w.askKey), parsed.entry == number
            else { return nil }
            let delivery: AskedQuestion.Delivery =
                if w.error != nil {
                    .failed
                } else {
                    self.delivery(
                        forSharedReply: w.replyEntry,
                        own: w.answer == nil ? .working(stableRowID(for: w.id)) : .settled)
                }
            return QuestionReplyRecord(reply: parsed.reply, words: w.words ?? "", delivery: delivery)
        }
        let pendingRecords: [QuestionReplyRecord] = activePending.compactMap { p in
            guard let parsed = QuestionReply.parse(p.key), parsed.entry == number else { return nil }
            let own: AskedQuestion.Delivery =
                switch p.phase {
                case .sending: .working(p.id)
                case .waiting: .waiting
                case .answered: .settled
                case .failed, .stopped: .failed
                }
            let delivery =
                own == .failed ? .failed : self.delivery(forSharedReply: p.replyEntry, own: own)
            return QuestionReplyRecord(reply: parsed.reply, words: p.words, delivery: delivery)
        }
        return (wireRecords + pendingRecords).sorted { $0.reply < $1.reply }
    }

    /// His answer to question `at` of `entry`'s answer, tapped or in his own words: sent to Life immediately so Life
    /// begins working even while other questions in the same block remain open (later answers steer the active turn).
    /// False when the question no longer waits: nothing was taken.
    @discardableResult public func answerOpenQuestion(
        _ at: Int, in entry: ThreadEntry, with words: String, screen: MainSessionScreen,
        input: MainSessionRequest.Input? = nil
    ) -> Bool {
        let words = words.split(whereSeparator: \.isNewline).joined(separator: " ")
            .trimmingCharacters(in: .whitespaces)
        guard !words.isEmpty, let number = entry.entry,
            questions(in: entry).contains(where: { $0.id == at && $0.state == .open })
        else { return false }
        let asked = askedQuestions(in: entry)
        // The answer Life already holds (and that didn't fail): he only closes the question again.
        let previous = answersGiven(to: number, asked: asked)[at]
        let isGiven = previous?.words == words && previous?.delivery != .failed
        reopenedQuestions[number]?.remove(at)
        // A tap answers what the bar over the field was for.
        if replyTarget?.entry.entry == number, replyTarget?.question == at { replyTarget = nil }
        guard !isGiven else { return true }
        var screen = screen
        // These answers are not about a reminder he changes next.
        if screen.open?.hasPrefix("rem_") == true { screen.open = nil }
        screen.title = ThreadNotification.replyTitle(
            entry: number, words: entry.words, result: wordsBeforeQuestions(in: entry).map { String($0.suffix(200)) })
        ask(
            QuestionReply.words([at: words], to: asked), screen: screen,
            input: input, key: nextReplyKey(to: number))
        return true
    }

    /// He taps an answered line, or "Not right?" on a settled one: the question opens again. Life hears of it once he
    /// answers.
    public func reopenQuestion(_ at: Int, in entry: ThreadEntry) {
        if let number = entry.entry { reopenedQuestions[number, default: []].insert(at) }
    }

    /// He leaves the thread: any answered question he opened again and left closes cleanly.
    public func closeReopenedQuestions() {
        reopenedQuestions = [:]
    }

    /// The key of his next reply to entry `number`'s questions.
    private func nextReplyKey(to number: Int) -> String {
        let used = (pending.map(\.key) + wire.compactMap(\.askKey) + deletedKeys).compactMap(QuestionReply.parse)
            .filter { $0.entry == number }.map(\.reply).max()
        return QuestionReply.key(entry: number, reply: used.map { $0 + 1 } ?? 0)
    }

    private func wordsBeforeQuestions(in entry: ThreadEntry) -> String? {
        var before: String?
        for part in parts(of: entry) {
            if case .block(.questions) = part { break }
            if case .markdown(let text) = part { before = text }
        }
        return before
    }

    /// What `reply` answers, over its bubble once the chat has moved on: the one question, else the words that led in. As
    /// Life wrote it, Markdown and all.
    public func questionAnswered(by reply: ThreadEntry) -> String? {
        guard let number = reply.answersQuestionsOf, let entry = entries.first(where: { $0.entry == number }) else {
            return nil
        }
        let asked = askedQuestions(in: entry)
        let answered = QuestionReply.answers(in: reply.words, to: asked)
        if answered.count == 1, let at = answered.keys.first { return questionText(at, in: entry) }
        return wordsBeforeQuestions(in: entry)
    }

    /// Question `at`'s own words, else the last paragraph before it, which asks it, Markdown and all.
    public func questionText(_ at: Int, in entry: ThreadEntry) -> String? {
        let asked = askedQuestions(in: entry)
        if asked.indices.contains(at), let question = asked[at].question { return question }
        return wordsBeforeQuestions(in: entry)?.components(separatedBy: "\n\n").last
    }
    /// The answer his next words reply to, shown in the bar over the field until he sends or drops it.
    /// A follow-up message queued behind an active turn (long-press Send → Queue), auto-sent once Life finishes
    /// or steered immediately via Send now.
    public struct QueuedAsk: Identifiable, Equatable, Sendable, Codable {
        public let id: UUID
        public let words: String
        public let files: [ThreadFile]
        public let screen: MainSessionScreen
        public let input: MainSessionRequest.Input?
        public let askKey: String
        /// When he wrote it: Life hears that time, however long it waits.
        public let at: Date?

        public init(
            id: UUID = UUID(), words: String, files: [ThreadFile] = [], screen: MainSessionScreen,
            input: MainSessionRequest.Input? = nil, askKey: String = UUID().uuidString, at: Date? = nil
        ) {
            self.id = id
            self.words = words
            self.files = files
            self.screen = screen
            self.input = input
            self.askKey = askKey
            self.at = at
        }
    }

    /// True while an ask is actively running or waiting offline ahead of queued follow-ups.
    /// One he stopped that has no call out is never sent again, so nothing waits for it.
    private var hasBlockingAsk: Bool {
        entries.contains { entry in
            switch entry.phase {
            case .waiting: true
            case .sending:
                owedStops[entry.id] == nil || flying.contains(entry.id) || !pending.contains { $0.id == entry.id }
            case .answered, .failed, .stopped: false
            }
        }
    }

    /// Queues a message to send automatically once the active turn settles; sends immediately if Life is already idle.
    @discardableResult
    public func queueAsk(
        _ words: String, files: [ThreadFile] = [], screen: MainSessionScreen,
        input: MainSessionRequest.Input? = nil
    ) -> UUID? {
        restoreIfNeeded()
        let trimmed = words.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty || !files.isEmpty else { return nil }
        if !hasBlockingAsk {
            return ask(words, files: files, screen: screen, input: input)
        }
        let item = QueuedAsk(words: trimmed, files: files, screen: screen, input: input, at: now())
        queuedAsks.append(item)
        save()
        return item.id
    }

    public func cancelQueuedAsk(_ id: UUID) {
        restoreIfNeeded()
        let before = queuedAsks.count
        queuedAsks.removeAll { $0.id == id }
        if queuedAsks.count != before { save() }
    }

    public func takeQueuedAskForEdit(_ id: UUID) -> QueuedAsk? {
        restoreIfNeeded()
        guard let index = queuedAsks.firstIndex(where: { $0.id == id }) else { return nil }
        let item = queuedAsks.remove(at: index)
        save()
        return item
    }

    public func sendQueuedAskNow(_ id: UUID) {
        restoreIfNeeded()
        guard let index = queuedAsks.firstIndex(where: { $0.id == id }) else { return }
        let item = queuedAsks.remove(at: index)
        send(item)
    }

    public func drainNextQueuedAskIfIdle() {
        restoreIfNeeded()
        guard !hasBlockingAsk, let next = queuedAsks.first else { return }
        queuedAsks.removeFirst()
        send(next)
    }

    private func send(_ item: QueuedAsk) {
        let id = ask(
            item.words, files: item.files, screen: item.screen, input: item.input, at: item.at, key: item.askKey)
        if id == nil { save() }
    }

}
