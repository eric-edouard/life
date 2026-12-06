import CoreImage.CIFilterBuiltins
import LifeConnector
import SwiftUI
import UIKit

/// The expanded notification view for any Life card: drafts render their full platform chat strip (`DraftBlock`),
/// while plans, payments/QR codes, events, paid runs, links, and questions render their rich structured content with
/// zero duplicated header text (`UNNotificationExtensionDefaultContentHidden = true`).
struct NotificationCardView: View {
    let check: Check?
    let fallbackTitle: String
    let fallbackSubtitle: String
    let fallbackBody: String

    @Environment(\.openURL) private var openURL

    var body: some View {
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

        if check.draft != nil {
            if let why = shortContext(for: check) {
                Text(why)
                    .font(.line)
                    .foregroundStyle(Palette.muted)
                    .lineLimit(2)
                    .fixedSize(horizontal: false, vertical: true)
            }
            if let draftView = DraftBlock(check: check, isBoxed: false, maxChatHeight: 228) {
                draftView
            }
        } else {
            nonDraftBody(check)
        }

        if let onSilence = check.onSilence?.trimmingCharacters(in: .whitespacesAndNewlines), !onSilence.isEmpty {
            Text(onSilence)
                .font(.meta)
                .foregroundStyle(Palette.muted)
                .fixedSize(horizontal: false, vertical: true)
        }
    }

    @ViewBuilder private func header(for check: Check) -> some View {
        let matter = check.shownMatter
        let deadline = check.deadline.map { DeadlineWords.when($0) }
        let isUrgent = check.deadline.map { $0.timeIntervalSinceNow <= 3 * 3600 } ?? false

        VStack(alignment: .leading, spacing: Metrics.Spacing.xs) {
            if matter != nil || deadline != nil {
                HStack(spacing: Metrics.Spacing.s) {
                    if let matter {
                        HStack(spacing: Metrics.Spacing.xs) {
                            if matter.important == true {
                                Circle()
                                    .fill(Palette.flag)
                                    .frame(width: Metrics.flagDot, height: Metrics.flagDot)
                            }
                            Text(matter.name)
                                .font(.metaStrong)
                                .foregroundStyle(Palette.muted)
                                .lineLimit(1)
                        }
                    }
                    Spacer(minLength: 0)
                    if let deadline {
                        Text(deadline)
                            .font(.metaStrong)
                            .foregroundStyle(isUrgent ? Palette.flag : Palette.muted)
                            .lineLimit(1)
                    }
                }
            }
            Text(cleanTitle(check.title))
                .font(.header)
                .foregroundStyle(Palette.fg)
                .fixedSize(horizontal: false, vertical: true)
        }
    }

    @ViewBuilder private func nonDraftBody(_ check: Check) -> some View {
        let title = cleanTitle(check.title)
        let question = check.question.trimmingCharacters(in: .whitespacesAndNewlines)
        if !question.isEmpty, question != title {
            Text(question)
                .font(.body15)
                .foregroundStyle(Palette.fg)
                .fixedSize(horizontal: false, vertical: true)
        }

        if check.isPlan == true, !check.planSteps.isEmpty {
            NotificationPlanView(steps: check.planSteps)
        }

        if let said = check.said {
            NotificationQuotedMessage(text: said.text, meta: said.line())
        }

        if let since = check.since {
            NotificationQuotedMessage(text: since.text, meta: since.line())
        }

        if let code = check.payCode {
            NotificationPayCode(code: code)
            let rows = check.shownNeedRows
            if !rows.isEmpty { NotificationNeedRows(rows: rows, openURL: openURL) }
        } else if let needs = check.needs, !needs.isEmpty {
            needsView(needs)
        }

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

    @ViewBuilder private func needsView(_ needs: [Check.Need]) -> some View {
        let specials = needs.filter { [.link, .event, .apify].contains($0.kind) }
        ForEach(Array(specials.enumerated()), id: \.offset) { _, need in
            switch need.kind {
            case .event:
                NotificationEventBox(rows: need.rows)
            case .apify:
                NotificationSpendLine(line: need.line)
            case .link:
                NotificationNeedRows(rows: need.rows, openURL: openURL)
            default:
                EmptyView()
            }
        }
        let standardRows = needs.filter { ![.link, .event, .apify].contains($0.kind) }.flatMap(\.rows)
        ForEach(Array(standardRows.filter { $0.glyph == .amount }.enumerated()), id: \.offset) { _, row in
            if case .copy(let figure, _)? = row.action {
                NotificationAmountBox(text: row.text, copy: figure)
            } else {
                NotificationAmountBox(text: row.text, copy: nil)
            }
        }
        let others = standardRows.filter { $0.glyph != .amount }
        if !others.isEmpty {
            NotificationNeedRows(rows: others, openURL: openURL)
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

    private func cleanTitle(_ title: String) -> String {
        title.replacingOccurrences(
            of: #",?\s*\d{4}-\d{2}-\d{2}(\s+\d{2}:\d{2})?"#, with: "", options: .regularExpression)
    }

    private func shortContext(for check: Check, limit: Int = 2) -> String? {
        guard let raw = check.context?.trimmingCharacters(in: .whitespacesAndNewlines), !raw.isEmpty else { return nil }
        let plain =
            raw
            .replacingOccurrences(of: #"\[([^\]]+)\]\([^)]+\)"#, with: "$1", options: .regularExpression)
            .replacingOccurrences(of: #"[*_`#]"#, with: "", options: .regularExpression)
            .split(whereSeparator: \.isNewline)
            .map { $0.trimmingCharacters(in: .whitespaces) }
            .filter { !$0.isEmpty }
            .prefix(limit)
            .joined(separator: " ")
        guard !plain.isEmpty, plain != check.title, plain != check.question else { return nil }
        return plain
    }
}

// MARK: - Lightweight Native Blocks

private struct NotificationPlanView: View {
    let steps: [Check.PlanStep]

    var body: some View {
        Text(steps.map(sentence).joined(separator: " "))
            .font(.body15)
            .foregroundStyle(Palette.fg)
            .fixedSize(horizontal: false, vertical: true)
    }

    private func sentence(_ step: Check.PlanStep) -> String {
        let text = step.text.prefix(1).lowercased() + step.text.dropFirst()
        let when = step.when.map { ", \($0)" } ?? ""
        return step.by == .owner ? "Your part: \(text)\(when)." : "I \(text)\(when)."
    }
}

private struct NotificationQuotedMessage: View {
    let text: String
    let meta: String

    var body: some View {
        VStack(alignment: .leading, spacing: Metrics.Spacing.xs) {
            VStack(alignment: .leading, spacing: Metrics.Spacing.xs) {
                Text(text)
                    .font(.body15)
                    .foregroundStyle(Palette.fg)
                    .fixedSize(horizontal: false, vertical: true)
                LineTranslation(text: text)
            }
            .padding(.horizontal, Metrics.Spacing.m)
            .padding(.vertical, Metrics.Spacing.s)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(Palette.tint, in: .rect(cornerRadius: Metrics.Radius.block))
            if !meta.isEmpty {
                Text(meta)
                    .font(.meta)
                    .foregroundStyle(Palette.muted)
            }
        }
    }
}

private struct NotificationAmountBox: View {
    let text: String
    let copy: String?

    var body: some View {
        let parts = text.split(separator: " ", maxSplits: 1).map(String.init)
        HStack(alignment: .firstTextBaseline, spacing: Metrics.Spacing.xs) {
            Text(parts.first ?? text).font(.profileName).foregroundStyle(Palette.fg)
            if parts.count > 1 { Text(parts[1]).font(.line).foregroundStyle(Palette.muted) }
        }
        .padding(Metrics.Spacing.m)
        .frame(maxWidth: .infinity)
        .overlay(alignment: .trailing) {
            if let copy {
                NotificationCopyButton(text: copy, label: "Copy the amount").padding(.trailing, Metrics.Spacing.xs)
            }
        }
        .cardGlass()
    }
}

private struct NotificationPayCode: View {
    let code: PayCode

    var body: some View {
        VStack(spacing: Metrics.Spacing.s) {
            if let image = Self.renderQR(code.payload) {
                Image(decorative: image, scale: 1)
                    .interpolation(.none)
                    .resizable()
                    .scaledToFit()
                    .frame(width: 148, height: 148)
                    .padding(Metrics.Spacing.s)
                    .background(Palette.qrPaper, in: .rect(cornerRadius: Metrics.Radius.control))
                    .accessibilityLabel("Payment code")
            }
            if let figure = code.figure {
                HStack(alignment: .firstTextBaseline, spacing: Metrics.Spacing.xs) {
                    Text(figure.number).font(.profileName).foregroundStyle(Palette.fg)
                    if let currency = figure.currency { Text(currency).font(.line).foregroundStyle(Palette.muted) }
                }
            }
            if let payee = code.payee {
                Text(payee).font(.line).foregroundStyle(Palette.muted)
            }
            if let invoice = code.invoiceAmount {
                Text("Its invoice says \(invoice)").font(.line).foregroundStyle(Palette.flag)
            }
        }
        .padding(Metrics.Spacing.m)
        .frame(maxWidth: .infinity)
        .cardGlass()
    }

    private static func renderQR(_ text: String) -> CGImage? {
        let filter = CIFilter.qrCodeGenerator()
        filter.message = Data(text.utf8)
        guard let output = filter.outputImage?.transformed(by: .init(scaleX: 8, y: 8)) else { return nil }
        return CIContext().createCGImage(output, from: output.extent)
    }
}

private struct NotificationEventBox: View {
    let rows: [NeedRow]

    var body: some View {
        let reminders =
            rows.first { $0.text.hasPrefix("Reminders: ") }
            .map { $0.text.dropFirst("Reminders: ".count).components(separatedBy: ", ") } ?? []
        let lines = rows.filter { !$0.text.hasPrefix("Reminders: ") }
        let unique = lines.enumerated().filter { i, row in !lines[..<i].contains { $0.text.contains(row.text) } }
        VStack(alignment: .leading, spacing: Metrics.Spacing.xs) {
            ForEach(Array(unique.enumerated()), id: \.offset) { index, pair in
                let text =
                    index == 0
                    ? pair.element.text.replacingOccurrences(
                        of: #",?\s*\d{4}-\d{2}-\d{2}(\s+\d{2}:\d{2})?"#, with: "", options: .regularExpression)
                    : pair.element.text
                Text(text)
                    .font(index == 0 ? .rowTitle : .line)
                    .foregroundStyle(index == 0 ? Palette.fg : Palette.muted)
                    .fixedSize(horizontal: false, vertical: true)
            }
            if !reminders.isEmpty {
                HStack(spacing: Metrics.Spacing.xs) {
                    ForEach(reminders.prefix(3), id: \.self) { lead in
                        Label(lead, systemImage: "bell")
                            .font(.meta)
                            .foregroundStyle(Palette.muted)
                            .padding(.horizontal, Metrics.Spacing.s)
                            .padding(.vertical, Metrics.Spacing.xs)
                            .background(Palette.tint, in: .capsule)
                    }
                }
                .padding(.top, Metrics.Spacing.xs)
            }
        }
        .padding(Metrics.Spacing.m)
        .frame(maxWidth: .infinity, alignment: .leading)
        .cardGlass()
    }
}

private struct NotificationSpendLine: View {
    let line: String

    var body: some View {
        HStack(spacing: Metrics.Spacing.m) {
            Image(systemName: "magnifyingglass")
                .font(.line)
                .foregroundStyle(Palette.muted)
                .accessibilityHidden(true)
            Text(line)
                .font(.body15)
                .foregroundStyle(Palette.fg)
                .fixedSize(horizontal: false, vertical: true)
        }
        .padding(Metrics.Spacing.m)
        .frame(maxWidth: .infinity, alignment: .leading)
        .cardGlass()
    }
}

private struct NotificationNeedRows: View {
    let rows: [NeedRow]
    let openURL: OpenURLAction

    var body: some View {
        VStack(alignment: .leading, spacing: Metrics.Spacing.s) {
            ForEach(Array(rows.enumerated()), id: \.offset) { _, row in
                HStack(spacing: Metrics.Spacing.m) {
                    Image(systemName: symbol(row.glyph))
                        .font(.line)
                        .foregroundStyle(Palette.muted)
                        .frame(width: 20)
                        .accessibilityHidden(true)
                    VStack(alignment: .leading, spacing: 0) {
                        Text(row.text)
                            .font(row.isFigure ? .monoTime : .body15)
                            .foregroundStyle(Palette.fg)
                            .fixedSize(horizontal: false, vertical: true)
                        if let detail = row.detail {
                            Text(detail).font(.meta).foregroundStyle(Palette.muted)
                        }
                    }
                    Spacer(minLength: 0)
                    switch row.action {
                    case .copy(let text, let label)?:
                        NotificationCopyButton(text: text, label: label)
                    case .open(let url, let label)?:
                        Button {
                            openURL(url)
                        } label: {
                            Glyph(.open, size: 16)
                                .foregroundStyle(Palette.muted)
                                .frame(width: Metrics.tapTarget, height: Metrics.tapTarget)
                        }
                        .buttonStyle(.plain)
                        .accessibilityLabel(label)
                    case nil:
                        EmptyView()
                    }
                }
            }
        }
        .padding(.horizontal, Metrics.Spacing.m)
        .padding(.vertical, Metrics.Spacing.s)
        .frame(maxWidth: .infinity, alignment: .leading)
        .cardGlass()
    }

    private func symbol(_ glyph: NeedRow.Glyph) -> String {
        switch glyph {
        case .bank: "building.columns"
        case .card: "creditcard"
        case .person: "person"
        case .amount: "eurosign"
        case .link: "link"
        case .note: "text.alignleft"
        }
    }
}

private struct NotificationCopyButton: View {
    let text: String
    let label: String
    @State private var isCopied = false

    var body: some View {
        Button {
            UIPasteboard.general.string = text
            isCopied = true
        } label: {
            Glyph(isCopied ? .tick : .copy, size: 16)
                .foregroundStyle(isCopied ? Palette.ok : Palette.fg)
                .frame(width: Metrics.tapTarget, height: Metrics.tapTarget)
                .contentShape(.circle)
        }
        .buttonStyle(.plain)
        .accessibilityLabel(isCopied ? "Copied" : label)
        .motion(Motion.react, value: isCopied)
        .task(id: isCopied) {
            guard isCopied else { return }
            try? await Task.sleep(for: .seconds(2))
            if !Task.isCancelled { isCopied = false }
        }
    }
}
