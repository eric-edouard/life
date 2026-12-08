import CoreImage.CIFilterBuiltins
import LifeConnector
import SwiftUI
import UIKit

// Shared, extension-safe card building blocks used by both the main app (`AskLook` / `AskParts`) and the expanded
// notification extension (`NotificationCardView`): one source of truth for sentences, quoted messages, need rows,
// amounts, QR payment codes (with provenance), calendar events, paid runs, and plan steps.

/// Lays views out left to right, starting a new line when the next one doesn't fit (words, chips).
public struct FlowLayout: Layout {
    public var spacing: CGFloat = 0
    public init(spacing: CGFloat = 0) { self.spacing = spacing }

    public func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
        let frames = frames(width: proposal.width ?? .infinity, subviews: subviews)
        return CGSize(width: proposal.width ?? frames.map(\.maxX).max() ?? 0, height: frames.map(\.maxY).max() ?? 0)
    }

    public func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) {
        for (subview, frame) in zip(subviews, frames(width: bounds.width, subviews: subviews)) {
            subview.place(
                at: CGPoint(x: bounds.minX + frame.minX, y: bounds.minY + frame.minY),
                proposal: ProposedViewSize(frame.size))
        }
    }

    private func frames(width: CGFloat, subviews: Subviews) -> [CGRect] {
        var frames: [CGRect] = []
        var x: CGFloat = 0
        var y: CGFloat = 0
        var lineHeight: CGFloat = 0
        for subview in subviews {
            var size = subview.sizeThatFits(.unspecified)
            if size.width > width { size = subview.sizeThatFits(ProposedViewSize(width: width, height: nil)) }
            if x > 0, x + size.width > width {
                x = 0
                y += lineHeight + spacing
                lineHeight = 0
            }
            frames.append(CGRect(origin: CGPoint(x: x, y: y), size: size))
            x += size.width + spacing
            lineHeight = max(lineHeight, size.height)
        }
        return frames
    }
}

extension String {
    /// A title without the date as the server wrote it ("Parents' meeting, 2026-11-19 18:00"): the slot says when.
    public var withoutRawDate: String {
        replacingOccurrences(of: #",?\s*\d{4}-\d{2}-\d{2}(\s+\d{2}:\d{2})?"#, with: "", options: .regularExpression)
    }
    public var nilIfEmpty: String? { isEmpty ? nil : self }
}

/// A sentence of Life's, `**bold**` honoured.
public struct AskSentence: View {
    public let markdown: String
    public var isMuted = false
    public init(markdown: String, isMuted: Bool = false) { (self.markdown, self.isMuted) = (markdown, isMuted) }

    public var body: some View {
        Text((try? AttributedString(markdown: markdown)) ?? AttributedString(markdown))
            .font(.body15).foregroundStyle(isMuted ? Palette.muted : Palette.fg)
            .multilineTextAlignment(.leading).frame(maxWidth: .infinity, alignment: .leading)
    }
}

/// A message an ask rests on, as its chat shows it to him: its words in their bubble, their English under them when
/// in another language (`LineTranslation`), then where and when it was said ("LINE, Thu 8 Oct").
public struct SaidMessage: View {
    public let text: String
    public let line: String?
    public init(text: String, line: String?) { (self.text, self.line) = (text, line) }

    public var body: some View {
        VStack(alignment: .leading, spacing: Metrics.Spacing.xs) {
            VStack(alignment: .leading, spacing: Metrics.Spacing.xs) {
                Text(text).font(.body15).foregroundStyle(Palette.fg).textSelection(.enabled)
                LineTranslation(text: text)
            }
            .padding(.horizontal, Metrics.Spacing.m).padding(.vertical, Metrics.Spacing.s)
            .background(Palette.tint, in: .rect(cornerRadius: Metrics.Radius.block))
            if let line {
                Text(line).font(.line).foregroundStyle(Palette.muted)
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }
}

/// A box of rows: a glyph, a fact, a copy or open mark when it has one. A copy shows a tick for 2 s: copied.
public struct NeedRows: View {
    public let rows: [NeedRow]
    public init(rows: [NeedRow]) { self.rows = rows }

    public var body: some View {
        VStack(alignment: .leading, spacing: Metrics.Spacing.s) {
            ForEach(Array(rows.enumerated()), id: \.offset) { _, row in
                HStack(spacing: Metrics.Spacing.m) {
                    Image(systemName: symbol(row.glyph)).font(.line).foregroundStyle(Palette.muted)
                        .frame(width: 20).accessibilityHidden(true)
                    VStack(alignment: .leading, spacing: 0) {
                        Text(row.text).font(row.isFigure ? .monoTime : .body15)
                        if let detail = row.detail { Text(detail).font(.meta).foregroundStyle(Palette.muted) }
                    }
                    Spacer(minLength: 0)
                    switch row.action {
                    case .copy(let text, let label)?: CopyButton(text: text, label: label)
                    case .open(let url, let label)?:
                        Link(destination: url) {
                            Glyph(.open, size: 16).foregroundStyle(Palette.muted)
                                .frame(width: Metrics.tapTarget, height: Metrics.tapTarget)
                        }
                        .accessibilityLabel(label)
                    case nil: EmptyView()
                    }
                }
            }
        }
        .padding(.horizontal, Metrics.Spacing.m).padding(.vertical, Metrics.Spacing.s).frame(
            maxWidth: .infinity, alignment: .leading
        )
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

/// The amount to pay, large (the original prototype's payment box).
public struct AmountBox: View {
    public let text: String
    /// The figure to paste in his bank app ("29606.50"); nil: nothing to copy.
    public var copy: String?
    public init(text: String, copy: String? = nil) { (self.text, self.copy) = (text, copy) }

    public var body: some View {
        // "240 EUR": the number large, its currency small beside it, the copy mark at the end.
        let parts = text.split(separator: " ", maxSplits: 1).map(String.init)
        HStack(alignment: .firstTextBaseline, spacing: Metrics.Spacing.xs) {
            Text(parts.first ?? text).font(.profileName)
            if parts.count > 1 { Text(parts[1]).font(.line).foregroundStyle(Palette.muted) }
        }
        .padding(Metrics.Spacing.l).frame(maxWidth: .infinity)
        .overlay(alignment: .trailing) {
            if let copy { CopyButton(text: copy, label: "Copy the amount").padding(.trailing, Metrics.Spacing.s) }
        }
        .cardGlass()
    }
}

/// A copy mark: a round clear-glass button; a tap copies `text`, the mark turns to a tick and a "Copied" capsule
/// springs up above it for 2 s, with a tap of the haptics. It stays by the button: nothing draws over the thread.
private struct CopyButton: View {
    let text: String
    let label: String
    @State private var isCopied = false

    var body: some View {
        Button {
            UIPasteboard.general.string = text
            isCopied = true
        } label: {
            Glyph(isCopied ? .tick : .copy, size: 18)
                .foregroundStyle(Palette.fg)
                .frame(width: 40, height: 40)
                .glassEffect(.clear.interactive(), in: .circle)
                .frame(width: Metrics.tapTarget, height: Metrics.tapTarget)
                .contentShape(.circle)
        }
        .buttonStyle(.plain).accessibilityLabel(isCopied ? "Copied" : label)
        .overlay(alignment: .top) {
            if isCopied {
                Text("Copied").font(.meta).foregroundStyle(Palette.fg)
                    .padding(.horizontal, Metrics.Spacing.m).padding(.vertical, Metrics.Spacing.xs + 2)
                    .floatingGlass()
                    .fixedSize()
                    .offset(y: -Metrics.tapTarget + Metrics.Spacing.xs)
                    .transition(.scale(scale: 0.5, anchor: .bottom).combined(with: .opacity))
                    .accessibilityHidden(true)
            }
        }
        .motion(Motion.react, value: isCopied)
        .sensoryFeedback(.success, trigger: isCopied) { _, isCopied in isCopied }
        // One clock for the tick: a second copy restarts it, and a cancelled wait clears nothing.
        .task(id: isCopied) {
            guard isCopied else { return }
            do {
                try await Task.sleep(for: .seconds(2))
                isCopied = false
            } catch {}
        }
    }
}

/// The payee's QR the phone draws: the code large on white, the amount, and where it came from.
public struct PayCodeBox: View {
    public let code: PayCode
    public init(code: PayCode) { self.code = code }

    public var body: some View {
        VStack(spacing: Metrics.Spacing.m) {
            QRImage(text: code.payload).frame(width: 168, height: 168).accessibilityLabel("Payment code")
            if let figure = code.figure {
                HStack(alignment: .firstTextBaseline, spacing: Metrics.Spacing.xs) {
                    Text(figure.number).font(.profileName)
                    if let currency = figure.currency { Text(currency).font(.line).foregroundStyle(Palette.muted) }
                }
            }
            if let payee = code.payee { Text(payee).font(.line).foregroundStyle(Palette.muted) }
            Text(code.source).font(.meta).foregroundStyle(Palette.faint)
            if let invoice = code.invoiceAmount {
                Text("Its invoice says \(invoice)").font(.line).foregroundStyle(Palette.flag)
            }
        }
        .padding(Metrics.Spacing.l).frame(maxWidth: .infinity)
        .cardGlass()
    }
}

public struct QRImage: View {
    public let text: String
    public init(text: String) { self.text = text }

    public var body: some View {
        if let image = Self.render(text) {
            Image(decorative: image, scale: 1).interpolation(.none).resizable().scaledToFit()
                .padding(Metrics.Spacing.s).background(Palette.qrPaper, in: .rect(cornerRadius: Metrics.Radius.control))
        }
    }

    private static func render(_ text: String) -> CGImage? {
        let filter = CIFilter.qrCodeGenerator()
        filter.message = Data(text.utf8)
        guard let output = filter.outputImage?.transformed(by: .init(scaleX: 8, y: 8)) else { return nil }
        return CIContext().createCGImage(output, from: output.extent)
    }
}

/// An event as its slot: the title and when, where, and its reminders as pills.
public struct EventBox: View {
    public let rows: [NeedRow]
    public init(rows: [NeedRow]) { self.rows = rows }

    public var body: some View {
        // The need's rows: its title and time, its place, then "Reminders: 1 h before, at 17:30".
        let reminders =
            rows.first { $0.text.hasPrefix("Reminders: ") }
            .map { $0.text.dropFirst("Reminders: ".count).components(separatedBy: ", ") } ?? []
        // Every fact once: a line another line already says (the place in the time line) is not drawn again, and the
        // title carries no raw date.
        let lines = rows.filter { !$0.text.hasPrefix("Reminders: ") }
        let rest = lines.enumerated().filter { i, row in !lines[..<i].contains { $0.text.contains(row.text) } }
            .map { i, row in i == 0 ? NeedRow(glyph: row.glyph, text: row.text.withoutRawDate) : row }
        VStack(alignment: .leading, spacing: Metrics.Spacing.s) {
            ForEach(Array(rest.enumerated()), id: \.offset) { index, row in
                Text(row.text).font(index == 0 ? .rowTitle : .line).foregroundStyle(
                    index == 0 ? Palette.fg : Palette.muted)
            }
            if !reminders.isEmpty {
                FlowLayout(spacing: Metrics.Spacing.s) {
                    ForEach(reminders, id: \.self) { lead in
                        Label(lead, systemImage: "bell").font(.meta).foregroundStyle(Palette.muted)
                            .padding(.horizontal, Metrics.Spacing.m).padding(.vertical, Metrics.Spacing.xs)
                            .background(Palette.tint, in: .capsule)
                    }
                }
            }
        }
        .padding(Metrics.Spacing.m).frame(maxWidth: .infinity, alignment: .leading)
        .cardGlass()
    }
}

/// A paid run's estimate and its cap, as Life words them.
public struct SpendLine: View {
    public let line: String
    public init(line: String) { self.line = line }

    public var body: some View {
        HStack(spacing: Metrics.Spacing.m) {
            Image(systemName: "magnifyingglass").font(.line).foregroundStyle(Palette.muted).accessibilityHidden(true)
            Text(line).font(.body15)
        }
        .padding(Metrics.Spacing.m).frame(maxWidth: .infinity, alignment: .leading)
        .cardGlass()
    }
}

/// A plan as one sentence: Life's steps in the first person, his own named as his (owner's pick: planned steps C v2).
/// Rendered as plain text so agent-supplied step text can never inject arbitrary-scheme Markdown links.
public struct PlanSentence: View {
    public let steps: [Decision.PlanStep]
    public init(steps: [Decision.PlanStep]) { self.steps = steps }

    public var body: some View {
        Text(steps.map(sentence).joined(separator: " "))
            .font(.body15)
            .foregroundStyle(Palette.fg)
            .multilineTextAlignment(.leading)
            .frame(maxWidth: .infinity, alignment: .leading)
            .fixedSize(horizontal: false, vertical: true)
    }

    private func sentence(_ step: Decision.PlanStep) -> String {
        let text = step.text.prefix(1).lowercased() + step.text.dropFirst()
        let when = step.when.map { ", \($0)" } ?? ""
        return step.by == .owner ? "Your part: \(text)\(when)." : "I \(text)\(when)."
    }
}

/// What a tap on a pill leads to, one muted line ("Yes: I list her under Fernway.").
public struct AskFoot: View {
    public let text: String
    public init(text: String) { self.text = text }
    public var body: some View {
        Text(text).font(.line).foregroundStyle(Palette.muted).frame(maxWidth: .infinity, alignment: .leading)
    }
}

/// Shared need-selection view for both the main app (`AskLook`) and the expanded notification (`NotificationCardView`):
/// renders QR pay codes, events, paid runs, amounts, and ordinary need rows in one place, delegating link presentation
/// to the caller (`LinkCard` in the app, `NeedRows` in the extension).
public struct CardNeedsView<LinkContent: View>: View {
    public let decision: Decision
    @ViewBuilder public let link: (Decision.Need) -> LinkContent

    public init(decision: Decision, @ViewBuilder link: @escaping (Decision.Need) -> LinkContent) {
        (self.decision, self.link) = (decision, link)
    }

    private var specials: [Decision.Need] {
        (decision.needs ?? []).filter { [.link, .event, .apify].contains($0.kind) }
    }

    public var body: some View {
        if let code = decision.payCode {
            PayCodeBox(code: code)
            let rows = decision.shownNeedRows
            if !rows.isEmpty { NeedRows(rows: rows) }
        } else if let needs = decision.needs, !needs.isEmpty {
            ForEach(Array(specials.enumerated()), id: \.offset) { _, need in
                switch need.kind {
                case .link: link(need)
                case .event: EventBox(rows: need.rows)
                case .apify: SpendLine(line: need.line)
                default: EmptyView()
                }
            }
            let rows = needs.filter { ![.link, .event, .apify].contains($0.kind) }.flatMap(\.rows)
            ForEach(Array(rows.filter { $0.glyph == .amount }.enumerated()), id: \.offset) { _, row in
                if case .copy(let figure, _)? = row.action {
                    AmountBox(text: row.text, copy: figure)
                } else {
                    AmountBox(text: row.text)
                }
            }
            let others = rows.filter { $0.glyph != .amount }
            if !others.isEmpty { NeedRows(rows: others) }
        }
    }
}
