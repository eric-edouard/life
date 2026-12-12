extension ActionState where Proof == ActionProof {
    /// What an answer on a row of Life's own questions says back when it ends, its card gone by then: Life's reason when it
    /// failed or did not end its step as asked, the day a Not now brings its card back, else `label` once Life took it
    /// (green only on Life's word). Nil: still running.
    public func heldAnswerWords(as label: String) -> (words: String, isDone: Bool)? {
        switch self {
        case .failed(let failure, _): return (failure.reason, false)
        case .succeeded(.answered(let result), _):
            if let error = result.changed?.ended?.error ?? result.changed?.added?.error ?? result.changed?.ran?.error {
                return ("Your answer was recorded. \(error)", false)
            }
            return (result.changed?.snoozed() ?? label, true)
        case .succeeded: return (label, true)
        default: return nil
        }
    }

    /// Reason string used when a different answer (e.g. Later) is already running for the same card.
    public static let anotherAnswerRunningReason = "Another answer is still running for this card."

    /// Returned when a different answer (e.g. Later) is already running for the same card so an incoming Send never
    /// reports "Sending…" when Send never started.
    public static var anotherAnswerRunning: Self {
        .failed(ActionFailure(reason: anotherAnswerRunningReason, retry: .allowed), steps: [])
    }

    /// Headline and detail for a notification banner after answering `decision` with `request`: outgoing sends use
    /// `DraftDelivery` so uncertain sends (`may_have_gone` / `pending`) say "May have gone." and a lost final response
    /// after the `confirmed` step says "Sent.", never "Not done".
    public func notificationOutcome(for decision: RequestForOwner, request: AnswerRequest) -> (
        word: String, line: String
    ) {
        if decision.options.contains(where: { $0.outgoing == true && request.options.contains($0.id) }) {
            return sendOutcome(to: decision.draft?.to, title: decision.title, channel: decision.draft?.channel)
        }
        let option = decision.options.first { request.options.contains($0.id) }
        if let outcome = AnswerOutcome.of(self, option: option, needs: decision.needs, doneSeenBy: decision.doneSeenBy)
        {
            let word =
                switch outcome.state {
                case .settled: "Done"
                case .running, .looking: "Under way"
                case .waitingOnSomeone: "Still open"
                }
            return (word, outcome.line)
        }
        if let said = heldAnswerWords(as: "Done") { return (said.isDone ? "Done" : "Not done", said.words) }
        return ("Not sure.", "Open Life to check \(decision.title) before trying again.")
    }

    /// A Send's banner: to `to` (a card's draft, or a quick suggestion's chat), `title` naming what to check.
    public func sendOutcome(to: String?, title: String, channel: String?) -> (word: String, line: String) {
        let sentLine = if let to, !to.isEmpty { "Sent to \(to)." } else { "Sent." }
        switch self {
        case .idle:
            return ("Not sure.", "Open Life to check \(title) before trying again.")
        case .running:
            if DraftDelivery(self) == .sent { return (DraftDelivery.sent.word, sentLine) }
            return ("Sending…", "Already sending. Open Life to check \(title).")
        case .succeeded, .failed:
            break
        }
        let delivery = DraftDelivery(self)
        let failed: String? =
            if case .failed(let failure, _) = self { failure.line(sends: true, checking: channel) } else { nil }
        switch delivery {
        case .sent: return (delivery.word, sentLine)
        case .mayHaveGone: return (delivery.word, failed ?? "Open Life to check \(title) before trying again.")
        case .partlySent:
            let why: String? = if case .failed(let failure, _) = self { failure.stopped?.why } else { nil }
            return (delivery.word, "The rest did not go\(why.map { ": \($0)" } ?? ""). Open Life to send it.")
        case .notSent, .handed: return (delivery.word, failed ?? "Open Life to check \(title).")
        }
    }
}
