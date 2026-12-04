import LifeConnector
import SwiftUI

/// Text-first ask link row in the chat thread (`ChatLinkRow`):
/// - Crisp white Markdown bullet + bold underlined title (zero subtitle by default)
/// - Optional compact chevron unfolds a quiet two-line preview underneath
/// - Tapping zooms smoothly into `AskFullScreenView`.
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

    /// Quiet two-line preview revealed ONLY when the chevron is tapped.
    private var previewSummary: String? {
        if isQueued { return UICopy.queued }
        if ask.state == .settled {
            let recipient = ask.check?.draft?.to
            return ask.closed?.sent == nil ? "Done" : recipient.map { "Sent to \($0)" } ?? "Sent"
        }
        if ask.state == .outdated {
            return ask.closed?.withdrawn?.why ?? "Out of date"
        }
        if let draftText = ask.check?.draft?.text?.trimmingCharacters(in: .whitespacesAndNewlines), !draftText.isEmpty {
            let who = ask.check?.draft?.to
            return who.map { "\($0): “\(draftText)”" } ?? "“\(draftText)”"
        }
        let question = ask.question.trimmingCharacters(in: .whitespacesAndNewlines)
        if !question.isEmpty, question != title {
            return question
        }
        if let context = ask.check?.context?.trimmingCharacters(in: .whitespacesAndNewlines), !context.isEmpty {
            return context
        }
        return [look?.line, ask.check?.deadline.map { DeadlineWords.day($0, now: life.now()) }]
            .compactMap(\.self).joined(separator: " · ").nilIfEmpty
    }

    private var lead: String? {
        guard isBrought else { return nil }
        return ask.check?.context.map { words in
            let line = words.trimmingCharacters(in: .whitespacesAndNewlines)
            guard !line.contains("\n") else { return line }
            return (line.hasSuffix(".") ? String(line.dropLast()) : line) + ":"
        }
    }

    /// A long press: open it, answer what ends it or put it off, without opening; never a send, nor an answer that
    /// needs more than the tap.
    @ViewBuilder private var menu: some View {
        Button("Open", systemImage: "arrow.up.forward") { door?.open(.ask(.ref(ask.ref))) }
        if let check = ask.check, ask.isAnswerable, !life.isOutOfReach {
            ForEach(check.options.filter { $0.ends != nil && $0.takes == nil && $0.outgoing != true }, id: \.id) { o in
                Button(o.label) { Task { await life.answer(AnswerRequest(ref: ask.ref, options: [o.id])) } }
            }
            Button("Later", systemImage: "clock") { Task { await life.later(ask.ref) } }
        }
        Button("Copy", systemImage: "doc.on.doc") { UIPasteboard.general.string = title }
    }

    var body: some View {
        VStack(alignment: .leading, spacing: Metrics.Spacing.xs) {
            if let lead {
                MarkdownView(text: lead, paragraph: .threadBody)
            }
            ChatLinkRow(
                title: title,
                summary: previewSummary,
                marker: marker,
                isFaded: ask.state == .outdated,
                accessibilityID: AID.askRow(ask.ref)
            ) { zoomID in
                door?.open(.ask(.ref(ask.ref, sourceID: zoomID)))
            }
            .contextMenu { menu }
        }
        .id(ask.ref)
    }
}
