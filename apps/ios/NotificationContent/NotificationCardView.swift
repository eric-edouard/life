import LifeWire
import LifeUI
import SwiftUI

/// The expanded notification view for any Life card: its title, lead question (`leadQuestion`), context
/// (`leadContext`) and draft (`DraftView`, its full chat or mail strip, as every surface draws it), then the card's body as the app draws it
/// (`RequestCard`), less what only the app has (people to pick, a bank app), with no default text
/// (`UNNotificationExtensionDefaultContentHidden`).
/// The whole card scrolls when taller than the expanded viewport so long email drafts and attachments remain fully
/// readable before Send.
struct NotificationCardView: View {
    let requestForOwner: RequestForOwner?
    /// A draft-ready notification: its network, its title, then every bubble (`fallbackBody`, one per line) dashed, as
    /// `DraftView` draws words alone, with no chat strip, picture or "See full chat" row.
    var isDraftReady = false
    /// Life's answer to his ask, as the notification kept it.
    var answer: String?
    /// The answer's question has its answers as the notification's buttons.
    var hasAnswerButtons = false
    let fallbackTitle: String
    let fallbackSubtitle: String
    let fallbackBody: String
    /// Opens it in Life, as a tap on the notification does.
    let openLife: () -> Void
    /// Its height, each time it changes: an answer's Markdown is read after its first frame.
    let measured: () -> Void

    var body: some View {
        let isChatDraft = isDraftReady || (requestForOwner?.draft.map { !$0.isMail } ?? false)
        ViewThatFits(in: .vertical) {
            cardStack
            ScrollView { cardStack }
                .defaultScrollAnchor(isChatDraft ? .bottom : .top)
                .scrollEdgeEffectStyle(.soft, for: .vertical)
        }
    }

    private var cardStack: some View {
        VStack(alignment: .leading, spacing: Metrics.Spacing.m) {
            if let requestForOwner {
                cardContent(requestForOwner)
            } else if isDraftReady {
                draftReadyContent
            } else if let answer {
                NotificationAnswerView(answer: answer, hasButtons: hasAnswerButtons, openLife: openLife)
            } else {
                fallbackContent
            }
        }
        .padding(Metrics.Spacing.l)
        .frame(maxWidth: .infinity, alignment: .leading)
        .onGeometryChange(for: CGFloat.self, of: \.size.height) { _ in measured() }
    }

    // MARK: Card

    @ViewBuilder private func cardContent(_ requestForOwner: RequestForOwner) -> some View {
        header(for: requestForOwner)

        if let question = requestForOwner.leadQuestion(beside: requestForOwner.title, drawsPeople: false) {
            Text(question)
                .font(.body15)
                .foregroundStyle(Palette.fg)
                .fixedSize(horizontal: false, vertical: true)
        }

        if let context = requestForOwner.leadContext(beside: requestForOwner.title) {
            MarkdownView(text: context, paragraph: .line, tone: Palette.muted)
        }

        if let draftView = DraftView(requestForOwner: requestForOwner, context: .notification) {
            draftView
        }
        RequestCard(requestForOwner: requestForOwner)

        if let deadlineLine = requestForOwner.deadlineLine() {
            Text(deadlineLine)
                .font(.meta)
                .foregroundStyle(Palette.muted)
                .fixedSize(horizontal: false, vertical: true)
        }

        if let onlyInLife = OwnerRequestNotification.onlyInLife(requestForOwner) {
            Text(onlyInLife)
                .font(.meta)
                .foregroundStyle(Palette.muted)
                .fixedSize(horizontal: false, vertical: true)
        }
    }

    @ViewBuilder private func header(for requestForOwner: RequestForOwner) -> some View {
        let matter = requestForOwner.shownMatter
        let lead = matter?.name ?? GlanceCopy.life
        let deadline = requestForOwner.deadline.map { DeadlineWords.when($0) }
        let isUrgent = requestForOwner.isDeadlineToday()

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
                }
                Spacer(minLength: 0)
                if let deadline {
                    Text(deadline)
                        .font(.metaStrong)
                        .foregroundStyle(isUrgent ? Palette.flag : Palette.muted)
                }
            }
            .lineLimit(1)
            Text(requestForOwner.title)
                .font(.header)
                .foregroundStyle(Palette.fg)
                .fixedSize(horizontal: false, vertical: true)
        }
    }

    // MARK: Offline / Fallback

    private var draftReadyContent: some View {
        VStack(alignment: .leading, spacing: Metrics.Spacing.xs) {
            // Its network, where a card has its matter.
            if !fallbackSubtitle.isEmpty {
                Text(fallbackSubtitle).font(.metaStrong).foregroundStyle(Palette.muted)
            }
            Text(fallbackTitle)
                .font(.header)
                .foregroundStyle(Palette.fg)
                .fixedSize(horizontal: false, vertical: true)
                .padding(.bottom, Metrics.Spacing.s)
            // A bubble holding a line break draws as two; the body is all that is kept (spec §8.1).
            DraftView(
                words: fallbackBody.split(separator: "\n", omittingEmptySubsequences: true).map(String.init), to: "",
                channel: nil)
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
