import LifeConnector
import SwiftUI

/// The expanded notification view for any Life card: drafts render their full platform chat or mail strip
/// (`DraftBlock`), while plans, payments/QR codes, events, paid runs, links, and questions reuse the shared
/// `CardBlocks` components with zero duplicated default text (`UNNotificationExtensionDefaultContentHidden = true`).
/// The whole card scrolls when taller than the expanded viewport so long email drafts and attachments remain fully
/// readable before Send.
struct NotificationCardView: View {
    let check: Check?
    let fallbackTitle: String
    let fallbackSubtitle: String
    let fallbackBody: String

    var body: some View {
        ViewThatFits(in: .vertical) {
            cardStack
            ScrollView { cardStack }
        }
    }

    private var cardStack: some View {
        VStack(alignment: .leading, spacing: Metrics.Spacing.m) {
            if let check {
                cardContent(check)
            } else {
                fallbackContent
            }
        }
        .padding(Metrics.Spacing.l)
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    // MARK: Card

    @ViewBuilder private func cardContent(_ check: Check) -> some View {
        header(for: check)

        let title = check.title.trimmingCharacters(in: .whitespacesAndNewlines)
        let question = check.question.trimmingCharacters(in: .whitespacesAndNewlines)
        if !question.isEmpty, question != title {
            Text(question)
                .font(.body15)
                .foregroundStyle(Palette.fg)
                .fixedSize(horizontal: false, vertical: true)
        }

        if check.draft != nil {
            if let why = shortContext(for: check) {
                Text(why)
                    .font(.line)
                    .foregroundStyle(Palette.muted)
                    .lineLimit(2)
                    .fixedSize(horizontal: false, vertical: true)
            }
            if let draftView = DraftBlock(check: check, isBoxed: false) {
                draftView
            }
            cardExtras(check)
        } else {
            nonDraftBody(check)
        }

        if let deadlineLine = check.deadlineLine() {
            Text(deadlineLine)
                .font(.meta)
                .foregroundStyle(Palette.muted)
                .fixedSize(horizontal: false, vertical: true)
        }
    }

    @ViewBuilder private func header(for check: Check) -> some View {
        let who = check.agentName(runtime: nil) ?? "Life"
        let matter = check.shownMatter
        let lead = [who, matter?.name].compactMap { $0 }.joined(separator: " · ")
        let deadline = check.deadline.map { DeadlineWords.when($0) }
        let isUrgent = check.isDeadlineToday()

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
            Text(check.title)
                .font(.header)
                .foregroundStyle(Palette.fg)
                .fixedSize(horizontal: false, vertical: true)
        }
    }

    @ViewBuilder private func nonDraftBody(_ check: Check) -> some View {
        cardExtras(check)

        let hasRichBody =
            (check.isPlan == true && !check.planSteps.isEmpty)
            || check.said != nil
            || check.since != nil
            || check.payCode != nil
            || !(check.needs ?? []).isEmpty
        if !hasRichBody, let extra = shortContext(for: check, limit: 3) {
            Text(extra)
                .font(.line)
                .foregroundStyle(Palette.muted)
                .lineLimit(3)
                .fixedSize(horizontal: false, vertical: true)
        }
    }

    @ViewBuilder private func cardExtras(_ check: Check) -> some View {
        if check.isPlan == true, !check.planSteps.isEmpty {
            PlanSentence(steps: check.planSteps)
        }

        if let said = check.said {
            SaidMessage(text: said.text, line: said.line().nilIfEmpty)
        }

        if let since = check.since {
            SaidMessage(text: since.text, line: since.line().nilIfEmpty)
        }

        CardNeedsView(check: check) { need in
            NeedRows(rows: need.rows)
        }
        if let foot = check.needsFoot {
            AskFoot(text: foot)
        }
    }

    // MARK: Offline / Fallback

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

    // MARK: Helpers

    private func shortContext(for check: Check, limit: Int = 2) -> String? {
        guard let raw = check.contextBeyond([check.title, check.question]) else { return nil }
        let parsed =
            (try? AttributedString(
                markdown: raw, options: .init(interpretedSyntax: .inlineOnlyPreservingWhitespace)
            ))
            .map { String($0.characters) } ?? raw
        let plain =
            parsed
            .split(whereSeparator: \.isNewline)
            .map { $0.trimmingCharacters(in: .whitespaces) }
            .filter { !$0.isEmpty }
            .prefix(limit)
            .joined(separator: " ")
        return plain.nilIfEmpty
    }
}
