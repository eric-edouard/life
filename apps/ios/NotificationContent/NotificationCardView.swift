import LifeWire
import LifeUI
import SwiftUI

/// The expanded notification view for any Life card: its title, lead question (`leadQuestion`), context
/// (`leadContext`) and draft (`DraftBlock`, its full chat or mail strip), then the card's body as the app draws it
/// (`RequestCard`), less what only the app has (people to pick, a bank app), with no default text
/// (`UNNotificationExtensionDefaultContentHidden`).
/// The whole card scrolls when taller than the expanded viewport so long email drafts and attachments remain fully
/// readable before Send.
struct NotificationCardView: View {
    let decision: RequestForOwner?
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

    @ViewBuilder private func cardContent(_ decision: RequestForOwner) -> some View {
        header(for: decision)

        if let question = decision.leadQuestion(beside: decision.title, drawsPeople: false) {
            Text(question)
                .font(.body15)
                .foregroundStyle(Palette.fg)
                .fixedSize(horizontal: false, vertical: true)
        }

        if let context = decision.leadContext(beside: decision.title) {
            MarkdownView(text: context, paragraph: .line, tone: Palette.muted)
        }

        if let draftView = DraftBlock(decision: decision, isBoxed: false) {
            draftView
        }
        RequestCard(decision: decision)

        if let deadlineLine = decision.deadlineLine() {
            Text(deadlineLine)
                .font(.meta)
                .foregroundStyle(Palette.muted)
                .fixedSize(horizontal: false, vertical: true)
        }
    }

    @ViewBuilder private func header(for decision: RequestForOwner) -> some View {
        let matter = decision.shownMatter
        let lead = matter?.name ?? GlanceCopy.life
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
