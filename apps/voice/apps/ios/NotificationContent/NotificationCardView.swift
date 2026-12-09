import LifeConnector
import LifeUI
import SwiftUI

/// The expanded notification view for any Life card: drafts render their full platform chat or mail strip
/// (`DraftBlock`), while plans, payments/QR codes, events, paid runs, links, and questions reuse the shared
/// `CardBlocks` components with zero duplicated default text (`UNNotificationExtensionDefaultContentHidden = true`).
/// The whole card scrolls when taller than the expanded viewport so long email drafts and attachments remain fully
/// readable before Send.
struct NotificationCardView: View {
    let decision: Decision?
    /// A draft-ready notification: its title, then every bubble (`fallbackBody`, one per line) dashed, as `DraftBlock`
    /// draws a draft, with no chat strip, picture or "See full chat" row.
    var isDraftReady = false
    let fallbackTitle: String
    let fallbackSubtitle: String
    let fallbackBody: String

    var body: some View {
        let isChatDraft = isDraftReady || (decision?.draft.map { !$0.isMail } ?? false)
        ViewThatFits(in: .vertical) {
            cardStack
            ScrollView { cardStack }.defaultScrollAnchor(isChatDraft ? .bottom : .top)
        }
    }

    private var cardStack: some View {
        VStack(alignment: .leading, spacing: Metrics.Spacing.m) {
            if let decision {
                cardContent(decision)
            } else if isDraftReady {
                draftReadyContent
            } else {
                fallbackContent
            }
        }
        .padding(Metrics.Spacing.l)
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    // MARK: Card

    @ViewBuilder private func cardContent(_ decision: Decision) -> some View {
        header(for: decision)

        let title = decision.title.trimmingCharacters(in: .whitespacesAndNewlines)
        let question = decision.question.trimmingCharacters(in: .whitespacesAndNewlines)
        if !question.isEmpty, question != title {
            Text(question)
                .font(.body15)
                .foregroundStyle(Palette.fg)
                .fixedSize(horizontal: false, vertical: true)
        }

        if let context = decision.contextBeyond([decision.title, decision.question]) {
            MarkdownView(text: context, paragraph: .line, tone: Palette.muted)
        }

        if let draftView = DraftBlock(decision: decision, isBoxed: false) {
            draftView
        }
        cardExtras(decision)

        if let deadlineLine = decision.deadlineLine() {
            Text(deadlineLine)
                .font(.meta)
                .foregroundStyle(Palette.muted)
                .fixedSize(horizontal: false, vertical: true)
        }
    }

    @ViewBuilder private func header(for decision: Decision) -> some View {
        let matter = decision.shownMatter
        let lead = matter?.name ?? "Life"
        let deadline = decision.deadline.map { DeadlineWords.when($0) }
        let isUrgent = decision.isDeadlineToday()

        VStack(alignment: .leading, spacing: Metrics.Spacing.xs) {
            HStack(spacing: Metrics.Spacing.s) {
                HStack(spacing: Metrics.Spacing.xs) {
                    if matter?.important == true {
                        Circle()
                            .fill(Palette.flag)
                            .frame(width: Metrics.flagDot, height: Metrics.flagDot)
                    }
                    Text(lead)
                        .font(.metaStrong)
                        .foregroundStyle(Palette.muted)
                        .lineLimit(1)
                }
                Spacer(minLength: 0)
                if let deadline {
                    Text(deadline)
                        .font(.metaStrong)
                        .foregroundStyle(isUrgent ? Palette.flag : Palette.muted)
                        .lineLimit(1)
                }
            }
            Text(decision.title)
                .font(.header)
                .foregroundStyle(Palette.fg)
                .fixedSize(horizontal: false, vertical: true)
        }
    }

    @ViewBuilder private func cardExtras(_ decision: Decision) -> some View {
        if decision.group == .newMatter, let goal = decision.goal?.trimmingCharacters(in: .whitespacesAndNewlines),
            !goal.isEmpty
        {
            MarkdownView(text: goal, paragraph: .body15, tone: Palette.fg)
        }

        if decision.isPlan == true, !decision.planSteps.isEmpty {
            PlanSentence(steps: decision.planSteps)
        }

        if let said = decision.said {
            SaidMessage(text: said.text, line: said.line().nilIfEmpty)
        }

        if let since = decision.since {
            SaidMessage(text: since.text, line: since.line().nilIfEmpty)
        }

        CardNeedsView(decision: decision) { need in
            NeedRows(rows: need.rows)
        }
        if let foot = decision.needsFoot {
            AskFoot(text: foot)
        }
    }

    // MARK: Offline / Fallback

    private var draftReadyContent: some View {
        VStack(alignment: .leading, spacing: Metrics.Spacing.xs) {
            Text(fallbackTitle)
                .font(.header)
                .foregroundStyle(Palette.fg)
                .fixedSize(horizontal: false, vertical: true)
                .padding(.bottom, Metrics.Spacing.s)
            // ponytail: a bubble holding a line break draws as two; the body is all that is kept (spec §8.1).
            let bubbles = fallbackBody.split(separator: "\n", omittingEmptySubsequences: true).map(String.init)
            ForEach(bubbles.indices, id: \.self) { i in
                MessageBubble(tone: .washed, look: ChatLook.of(nil), isDashed: true) {
                    Text(bubbles[i]).font(.line).textSelection(.enabled)
                }
                .messageSide(isMine: true)
            }
        }
    }

    private var fallbackContent: some View {
        VStack(alignment: .leading, spacing: Metrics.Spacing.xs) {
            if !fallbackSubtitle.isEmpty {
                Text(fallbackSubtitle)
                    .font(.metaStrong)
                    .foregroundStyle(Palette.muted)
            }
            if !fallbackTitle.isEmpty {
                Text(fallbackTitle)
                    .font(.header)
                    .foregroundStyle(Palette.fg)
                    .fixedSize(horizontal: false, vertical: true)
            }
            if !fallbackBody.isEmpty {
                Text(fallbackBody)
                    .font(.body15)
                    .foregroundStyle(Palette.fg)
                    .fixedSize(horizontal: false, vertical: true)
            }
        }
    }
}
