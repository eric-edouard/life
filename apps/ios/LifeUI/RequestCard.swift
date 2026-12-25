import LifeWire
import SwiftUI

private let kGroupedNeedPartCount: Int = 2

/// A card's body, the same in the app and the expanded notification, which differ only by their slots: `people` (the
/// app's read-along clips, voice chips, network identity and person cards), `link` (the app's `LinkCard`, the
/// notification's rows), `place` (the app's `PlaceAnswer`, the notification's rows) and `bankApp` (the app's, which
/// opens it). One order: people, the card's words (`cardWords`), its needs (`needParts`), its bank app, what a tap
/// leads to (`needsFoot`), its plan.
public struct RequestCard<People: View, Link: View, Place: View, Bank: View>: View {
    let requestForOwner: RequestForOwner
    let people: People
    let link: (RequestForOwner.Need) -> Link
    let place: (RequestForOwner.Need) -> Place
    let bankApp: (BankApp) -> Bank
    /// Whether a call's button is drawn: the app dials, a notification's extension can't.
    var canCall = true

    public init(
        requestForOwner: RequestForOwner, @ViewBuilder people: () -> People,
        @ViewBuilder link: @escaping (RequestForOwner.Need) -> Link,
        @ViewBuilder place: @escaping (RequestForOwner.Need) -> Place,
        @ViewBuilder bankApp: @escaping (BankApp) -> Bank
    ) {
        (self.requestForOwner, self.people, self.link, self.place, self.bankApp) = (
            requestForOwner, people(), link, place, bankApp
        )
    }

    public var body: some View {
        // Nothing to show takes no room: an empty stack would still take its gap on the page.
        Group(subviews: parts) { parts in
            if !parts.isEmpty { VStack(alignment: .leading, spacing: Metrics.Spacing.m) { parts } }
        }
    }

    @ViewBuilder private var parts: some View {
        people
        ForEach(Array(requestForOwner.cardWords.enumerated()), id: \.offset) { _, word in
            switch word {
            case .sentence(let markdown): AskSentence(markdown: markdown)
            case .said(let said): SaidMessage(text: said.text, line: said.line().nilIfEmpty)
            }
        }
        let needParts: [NeedPart] = requestForOwner.needParts
        if let grouped = Self.groupedAmountAndRows(needParts) {
            groupedNeedsView(amount: grouped.amount, rows: grouped.rows)
        } else {
            ForEach(Array(needParts.enumerated()), id: \.offset) { _, part in
                switch part {
                case .payCode(let code, let rows):
                    PayCodeBox(code: code)
                    if !rows.isEmpty { NeedRows(rows: rows) }
                case .code(let text, let label, let canCopy):
                    FixCodeBox(text: text, label: label, canCopy: canCopy)
                case .link(let need): link(need)
                case .place(let need): place(need)
                case .event(let rows): EventBox(rows: rows)
                case .call(let call): CallBox(call: call, canCall: canCall)
                case .command(let command): CommandBox(command: command)
                case .amount(let row):
                    if case .copy(let figure, _)? = row.action {
                        AmountBox(text: row.text, copy: figure)
                    } else {
                        AmountBox(text: row.text)
                    }
                case .rows(let rows): NeedRows(rows: rows)
                }
            }
        }
        if let app = requestForOwner.bankApp { bankApp(app) }
        if let foot = requestForOwner.needsFoot { AskFoot(text: foot) }
        if requestForOwner.isPlan == true, !requestForOwner.planSteps.isEmpty {
            PlanSentence(steps: requestForOwner.planSteps)
        }
    }
    /// Groups a single listing/payment amount with its supporting detail rows inside one compact glass surface.
    private func groupedNeedsView(amount: NeedRow, rows: [NeedRow]) -> some View {
        let copyFigure: String? = if case .copy(let figure, _)? = amount.action { figure } else { nil }
        return VStack(alignment: .leading, spacing: Metrics.Spacing.s) {
            AmountBox(text: amount.text, copy: copyFigure, isBoxed: false)
            NeedRows(rows: rows, isBoxed: false)
        }
        .padding(.horizontal, Metrics.Spacing.m).padding(.vertical, Metrics.Spacing.s)
        .frame(maxWidth: .infinity, alignment: .leading)
        .cardGlass()
    }

    private static func groupedAmountAndRows(_ parts: [NeedPart]) -> (amount: NeedRow, rows: [NeedRow])? {
        guard parts.count == kGroupedNeedPartCount, case .amount(let amount) = parts[0],
            case .rows(let rows) = parts[1], !rows.isEmpty
        else { return nil }
        return (amount, rows)
    }
}

extension RequestCard where People == EmptyView, Link == NeedRows, Place == NeedRows, Bank == EmptyView {
    /// The notification's body: its links and places as rows, no people to pick, no bank app nor call button (an extension opens no app).
    public init(requestForOwner: RequestForOwner) {
        self.init(
            requestForOwner: requestForOwner, people: { EmptyView() }, link: { NeedRows(rows: $0.rows) },
            place: { NeedRows(rows: $0.rows) }, bankApp: { _ in EmptyView() })
        canCall = false
    }
}

/// Prominent centered code tile for a fix card’s copyable PIN or confirmation code (Group 2 Fix; never invents an expiry).
private struct FixCodeBox: View {
    let text: String
    let label: String?
    let canCopy: Bool

    private var spokenCode: AttributedString {
        var attributed = AttributedString(text)
        attributed.accessibilitySpeechSpellsOutCharacters = true
        return attributed
    }

    var body: some View {
        VStack(spacing: Metrics.Spacing.s) {
            if let label, !label.isEmpty {
                Text(label)
                    .font(.heading)
                    .foregroundStyle(Palette.muted)
            }
            Text(text)
                .font(.pairingCode)
                .foregroundStyle(Palette.fg)
                .tracking(Metrics.Spacing.optical)
                .multilineTextAlignment(.center)
                .fixedSize(horizontal: false, vertical: true)
                .textSelection(.enabled)
                .accessibilityLabel(Text(spokenCode))
            if canCopy {
                CopyButton(text: text, label: PhoneCopy.copyCode(label))
            }
        }
        .padding(.horizontal, Metrics.Spacing.l)
        .padding(.vertical, Metrics.Spacing.l)
        .frame(maxWidth: .infinity)
        .cardGlass()
    }
}
