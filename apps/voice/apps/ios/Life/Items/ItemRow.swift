import LifeConnector
import SwiftUI

/// Text-first ask link row in the chat thread (`ChatLinkRow`):
/// - Bold underlined title (tapping opens the full-screen Ask zoom view)
/// - Optional trailing chevron that smoothly unfolds a quiet two-line preview
/// - Never renders an inline `AskCard` inside the chat thread.
struct ItemRow: View {
    let ask: ThreadAsk
    /// On its matter's page: the row's title is its question (the page's title is the matter's name).
    var isOnTheirMatter = false
    /// Life brought it to the bottom of the thread on its own: led by a short sentence of why.
    var isBrought = false
    @Environment(LifeStore.self) private var life
    @Environment(OutsideThreadDoor.self) private var door: OutsideThreadDoor?

    private var look: AskLook? { ask.check.map(AskLook.init) }

    private var title: String {
        isOnTheirMatter && !ask.question.isEmpty ? ask.question : look?.title(fallback: ask.title) ?? ask.title
    }

    private var sourceID: String { "ask.\(ask.ref)" }

    private var isQueued: Bool { life.isQueued(ask.ref) }

    private var marker: ChatLinkRow.Marker {
        if isQueued { return .muted }
        switch ask.state {
        case .settled: return .settled
        case .underWay: return .underWay(0.2)
        case .outdated, .later, .waitingOnSomeone: return .muted
        case .needsYou, .unknown:
            if let deadline = ask.check?.deadline,
                ["today", "tonight"].contains(DeadlineWords.day(deadline, now: life.now()))
            {
                return .urgent
            }
            if ask.check?.group == .fix { return .urgent }
            return .bullet
        }
    }

    private var statusLine: String? {
        if isQueued { return UICopy.queued }
        let recipient = ask.check?.draft?.to
        return switch ask.state {
        case .needsYou, .unknown:
            [look?.line, ask.check?.deadline.map { when($0) }].compactMap(\.self).joined(separator: " · ").nilIfEmpty
        case .later: ask.later.map { "\(UICopy.later) · \(when($0, withTime: true))" } ?? UICopy.later
        case .waitingOnSomeone: waitingLine
        case .settled: ask.closed?.sent == nil ? "Done" : recipient.map { "Sent to \($0)" } ?? "Sent"
        case .outdated: ask.closed?.withdrawn?.why ?? "Out of date"
        case .underWay: "Under way"
        }
    }

    private var waitingLine: String {
        let on = look?.face.flatMap { face in if case .party(let party) = face { party.name } else { nil } }
        let day = ask.at.map { when($0) }
        return [on.map { "Waiting on \($0)" } ?? "Waiting for a reply", day]
            .compactMap(\.self).joined(separator: " · ")
    }

    /// Quiet two-line preview unfolded by the chevron: draft snippet, context, or question.
    private var previewSummary: String? {
        if let draftText = ask.check?.draft?.text?.trimmingCharacters(in: .whitespacesAndNewlines), !draftText.isEmpty {
            let who = ask.check?.draft?.to
            return who.map { "\($0): “\(draftText)”" } ?? "“\(draftText)”"
        }
        if let context = ask.check?.context?.trimmingCharacters(in: .whitespacesAndNewlines), !context.isEmpty {
            return context
        }
        let question = ask.question.trimmingCharacters(in: .whitespacesAndNewlines)
        if !question.isEmpty, question != title {
            return question
        }
        return statusLine
    }

    private var lead: String? {
        guard isBrought else { return nil }
        return ask.check?.context.map { words in
            let line = words.trimmingCharacters(in: .whitespacesAndNewlines)
            guard !line.contains("\n") else { return line }
            return (line.hasSuffix(".") ? String(line.dropLast()) : line) + ":"
        }
    }

    private func when(_ date: Date, withTime: Bool = false) -> String {
        let day = DeadlineWords.day(date, now: life.now())
        return withTime ? "\(day) \(date.clock)" : day
    }

    var body: some View {
        VStack(alignment: .leading, spacing: Metrics.Spacing.xs) {
            if let lead {
                MarkdownView(text: lead, paragraph: .threadBody)
                    .foregroundStyle(Palette.fg)
            }
            ChatLinkRow(
                title: title,
                summary: previewSummary,
                statusLine: statusLine,
                marker: marker,
                isFaded: ask.state == .outdated,
                sourceID: sourceID,
                accessibilityID: AID.askRow(ask.ref)
            ) {
                door?.open(.ask(.ref(ask.ref, sourceID: sourceID)))
            }
        }
        .id(ask.ref)
    }
}
