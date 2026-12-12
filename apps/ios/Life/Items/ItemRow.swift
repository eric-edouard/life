import LifeWire
import LifeUI
import SwiftUI

/// An ask as a text-first link in the thread (`ChatLinkRow`: its state's dot, the title and its inline chevron);
/// a tap zooms into `CardFullScreenView`.
struct ItemRow: View {
    let ask: RequestThreadItem
    /// On its matter's page: the row's title is its question (the page's title is the matter's name).
    var isOnTheirMatter = false
    /// Life brought it to the bottom of the thread on its own: led by a short sentence of why.
    var isBrought = false
    @Environment(LifeStore.self) private var life
    @Environment(OutsideThreadDoor.self) private var door: OutsideThreadDoor?
    @Environment(\.isInThread) private var isInThread
    @State private var row = UUID()

    private var look: AskLook? { ask.decision.map(AskLook.init) }

    private var title: String {
        isOnTheirMatter && !ask.question.isEmpty ? ask.question : look?.title(fallback: ask.title) ?? ask.title
    }

    /// What a tap opens: the app its draft goes through, a person to confirm, its own icon, its matter's, else a bubble.
    private var face: ItemFace {
        guard let decision = ask.decision else { return .mark(.bubble) }
        if let draft = decision.draft { return draft.channel.map { .network($0) } ?? .mark(.bubble) }
        if decision.isAboutWho { return .mark(.person) }
        if let key = [decision.icon, decision.shownMatter?.icon].compactMap(\.self).first(where: LifeIcon.has) {
            return .icon(key)
        }
        return .mark(.bubble)
    }

    private var lead: String? {
        guard isBrought else { return nil }
        return ask.decision?.context.map { words in
            let line = words.trimmingCharacters(in: .whitespacesAndNewlines)
            guard !line.contains("\n") else { return line }
            return (line.hasSuffix(".") ? String(line.dropLast()) : line) + ":"
        }
    }

    /// A long press: open it, answer what ends it or put it off, without opening; never a send, nor an answer that
    /// needs more than the tap.
    @ViewBuilder private var menu: some View {
        Button(GlanceCopy.open) { door?.open(.ask(.ref(ask.ref))) }
        if let decision = ask.decision, ask.isAnswerable, !life.isOutOfReach {
            ForEach(decision.options.filter { $0.ends != nil && $0.takes == nil && $0.outgoing != true }, id: \.id) {
                o in
                Button(o.label) {
                    let target = life.pairedLife
                    Task {
                        await life.answerTapped(
                            AnswerRequest(ref: ask.ref, options: [o.id], cardVersion: decision.cardVersion),
                            on: decision, for: target)
                    }
                }
            }
            if !decision.isAboutWho {
                Button(UICopy.later) {
                    let target = life.pairedLife
                    Task { await life.later(ask.ref, for: target) }
                }
            }
        }
        Button(GlanceCopy.copy) { UIPasteboard.general.string = title }
    }

    var body: some View {
        VStack(alignment: .leading, spacing: Metrics.Spacing.xs) {
            if let lead {
                MarkdownView(text: lead, paragraph: .threadBody)
            }
            ChatLinkRow(
                title: title,
                marker: ask.marker(isQueued: life.cards.isQueued(ask.ref)),
                face: face,
                isFaded: ask.state == .outdated,
                accessibilityID: AID.askRow(ask.ref)
            ) {
                door?.open(.ask(.ref(ask.ref)), zoomFrom: zoomID(row))
            }
            .contextMenu { menu }
            .pageZoomSource(zoomID(row))
        }
        // In the thread and on screen, its ref goes with his next words, so Life knows which card he means; an overlay's
        // rows never count.
        .onScrollVisibilityChange(threshold: 0.5) { if isInThread { life.cards.show(ask.ref, row: row, isShown: $0) } }
        .onDisappear { if isInThread { life.cards.show(ask.ref, row: row, isShown: false) } }
        .id(ask.ref)
    }
}
