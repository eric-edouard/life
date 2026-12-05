import LifeConnector
import SwiftUI

// What Life puts to him, and what he sets: the ask card, a question's answers, a draft's quick edits, a settings
// block. Words go only on an ask's and a question's answers, a confirm's two choices and a draft's chips; every other
// control is a mark, or "Later".

/// An ask's answers: the recommended one filled and full width, the rest two to a row, "Later" first and once.
/// On an open item, the small pills flow together when space permits. Long labels wrap. While one is busy,
/// it keeps its fill and its spinner and the others dim.
struct AnswerPills: View {
    /// "Tell Life about this" (v2, 30 Nov): the last of an open item's pills, worded, never on a list row.
    struct Tell {
        enum Phase { case idle, armed, telling }
        let phase: Phase
        var id: String?
        let tap: () -> Void
    }

    /// One answer: the id a tap answers with (an option's), and the words on its pill. Every other property names
    /// answers by id, so two pills with the same words stay two answers.
    struct Answer: Hashable {
        let id: String
        let label: String

        init(id: String, label: String) { (self.id, self.label) = (id, label) }
        /// An answer whose words are its id (the gallery's samples).
        init(_ label: String) { self.init(id: label, label: label) }
    }

    /// The Later pill's id.
    static let later = "later"

    let answers: [Answer]
    var recommended: String?
    /// The answer that sends a draft: its words, then the send arrow.
    var sends: String?
    var hasLater = true
    /// A yes/no question: answers share a row, the likelier one filled and last before Tell Life.
    var isOneRow = false
    var busy: String?
    /// Live progress text shown in place of the busy pill's label (e.g. "Sending…", "Confirming…").
    var busyLabel: String?
    /// Confirmed pill that morphed to calm sage (`Palette.ok`) with a checkmark (e.g. `(id: "send", label: "Sent")`).
    var confirmed: (id: String, label: String)?
    /// The answers that cannot be tapped yet (one that takes his words, before he wrote them).
    var disabled: Set<String> = []
    /// The id of an answer's button, for the end-to-end tests.
    var identify: (String) -> String? = { _ in nil }
    var say: (String) -> Void = { _ in }
    /// Later asks when: its choices in the system's menu, then "Pick a time…" (`pickLater(nil)`). None: a plain Later.
    var laterChoices: [LaterChoice] = []
    var pickLater: (LaterChoice?) -> Void = { _ in }
    var tell: Tell?
    @Environment(\.dynamicTypeSize) private var size

    var body: some View {
        let recommended = answers.first { $0.id == self.recommended }
        let rest =
            (hasLater && recommended?.id != Self.later ? [Answer(id: Self.later, label: UICopy.later)] : [])
            + answers.filter { $0.id != recommended?.id && !(hasLater && $0.id == Self.later) }
        // At the largest sizes each answer gets the full width: a word is never broken to fit two.
        let per = size.isAccessibilitySize ? 1 : 2
        let oneRow = isOneRow && !size.isAccessibilitySize
        VStack(spacing: Metrics.Spacing.s) {
            if !oneRow, let recommended {
                pill(recommended, .filled)
            }
            if let tell, !size.isAccessibilitySize {
                FlowLayout(spacing: Metrics.Spacing.s) {
                    ForEach(rest, id: \.id) { pill($0, .quiet, size: .compact) }
                    if oneRow, let recommended {
                        pill(recommended, .filled, size: .compact)
                    }
                    TellLifePill(tell: tell, size: .compact)
                }
            } else if oneRow {
                HStack(spacing: Metrics.Spacing.s) {
                    ForEach(rest, id: \.id) { pill($0, .quiet) }
                    if let recommended { pill(recommended, .filled) }
                }
            } else {
                ForEach(Array(stride(from: 0, to: rest.count, by: per)), id: \.self) { i in
                    HStack(spacing: Metrics.Spacing.s) {
                        ForEach(rest[i..<min(i + per, rest.count)], id: \.id) { pill($0, .quiet) }
                    }
                }
                if let tell { TellLifePill(tell: tell) }
            }
        }
        .allowsHitTesting(busy == nil && confirmed == nil)
    }

    private func pill(_ answer: Answer, _ kind: PillStyle.Kind, size: PillStyle.Size = .row) -> some View {
        let isBusy = answer.id == busy
        let isConfirmed = answer.id == confirmed?.id
        let resolvedKind: PillStyle.Kind = isConfirmed ? .done : kind
        let isDimmed = (busy != nil && !isBusy) || (confirmed != nil && !isConfirmed)
        return Group {
            if answer.id == Self.later, !laterChoices.isEmpty, !isBusy {
                Menu {
                    ForEach(laterChoices, id: \.label) { choice in Button(choice.label) { pickLater(choice) } }
                    Button(UICopy.pickTime) { pickLater(nil) }
                } label: {
                    Text(answer.label).lineLimit(size == .compact ? 3 : nil)
                }
                .menuStyle(.button)
            } else {
                answerButton(answer, isBusy: isBusy, isConfirmed: isConfirmed, size: size)
            }
        }
        .buttonStyle(.pill(resolvedKind, size: size, isBusy: isBusy)).identified(identify(answer.id))
        .disabled(disabled.contains(answer.id) || isDimmed)
        .opacity(isDimmed ? Metrics.Opacity.dim : 1)
        .animation(Motion.standard, value: isDimmed)
    }

    private func answerButton(_ answer: Answer, isBusy: Bool, isConfirmed: Bool, size: PillStyle.Size) -> some View {
        Button {
            say(answer.id)
        } label: {
            HStack(spacing: Metrics.Spacing.s) {
                if isConfirmed {
                    Glyph(.tick, size: 14).accessibilityHidden(true)
                    Text(confirmed?.label ?? answer.label).lineLimit(size == .compact ? 3 : nil)
                } else {
                    // Answer labels wrap even in compact pills.
                    Text(isBusy ? (busyLabel ?? answer.label) : answer.label).lineLimit(size == .compact ? 3 : nil)
                    if !isBusy, answer.id == sends { Glyph(.send, size: 14).accessibilityHidden(true) }
                }
            }
        }
    }
}

/// "Tell Life" on an open item: cream once armed, then a spinner and "Telling Life…" while Life answers.
struct TellLifePill: View {
    let tell: AnswerPills.Tell
    var size: PillStyle.Size = .row

    var body: some View {
        Button(tell.phase == .telling ? "Telling Life…" : UICopy.tell, action: tell.tap)
            .lineLimit(1)
            .buttonStyle(.pill(tell.phase == .armed ? .filled : .quiet, size: size, isBusy: tell.phase == .telling))
            .identified(tell.id)
    }
}

/// A draft's quick edits (the card's `edits`): up to three chips under the draft, at its trailing edge, muted. A tapped
/// edit's chip goes (`ItemRow`); the round back arrow that would undo it needs the server (the lab's #1429).
struct EditChips: View {
    let edits: [String]
    /// The chip just tapped: it shows a spinner while Life changes the draft.
    var busy: String?
    var pick: (String) -> Void = { _ in }

    var body: some View {
        // A chip is never broken: at large text sizes whole chips wrap to the next line.
        RightFlow(spacing: Metrics.Spacing.s) {
            ForEach(edits.prefix(3), id: \.self) { edit in
                QuietChip(edit, isMuted: true, isBusy: edit == busy) { pick(edit) }.fixedSize()
            }
        }
        .frame(maxWidth: .infinity, alignment: .trailing)
    }
}

/// Views in lines that wrap whole, each line flush right.
private struct RightFlow: Layout {
    var spacing: CGFloat

    private func lines(_ subviews: Subviews, width: CGFloat) -> [[Int]] {
        var lines: [[Int]] = [[]]
        var x: CGFloat = 0
        for (i, view) in subviews.enumerated() {
            let w = view.sizeThatFits(.unspecified).width
            if x > 0, x + w > width { lines.append([]); x = 0 }
            lines[lines.count - 1].append(i)
            x += w + spacing
        }
        return lines
    }

    func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
        let width = proposal.width ?? .infinity
        let rows = lines(subviews, width: width)
        var heights: [CGFloat] = []
        var widest: CGFloat = 0
        for row in rows {
            let sizes = row.map { subviews[$0].sizeThatFits(.unspecified) }
            heights.append(sizes.map(\.height).max() ?? 0)
            let total: CGFloat = sizes.map(\.width).reduce(0, +)
            widest = max(widest, total + spacing * CGFloat(max(row.count - 1, 0)))
        }
        let gaps: CGFloat = spacing * CGFloat(max(rows.count - 1, 0))
        return CGSize(
            width: proposal.width ?? widest, height: heights.reduce(0, +) + gaps)
    }

    func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) {
        var y = bounds.minY
        for row in lines(subviews, width: bounds.width) {
            let sizes = row.map { subviews[$0].sizeThatFits(.unspecified) }
            var x = bounds.maxX - sizes.map(\.width).reduce(0, +) - spacing * CGFloat(max(row.count - 1, 0))
            for (i, size) in zip(row, sizes) {
                subviews[i].place(at: CGPoint(x: x, y: y), proposal: ProposedViewSize(size))
                x += size.width + spacing
            }
            y += (sizes.map(\.height).max() ?? 0) + spacing
        }
    }
}

/// Life's settings, no page: a block in its answer. Its rows act in place (a switch, a value pill), a green tick for a
/// second after one went through.
struct SettingsBlock<Rows: View>: View {
    @ViewBuilder var rows: Rows

    var body: some View {
        VStack(spacing: 0) { rows }.padding(.horizontal, Metrics.Spacing.l).card()
    }
}

/// A stored setting changed. Restart the tick on another change and clear it when this row disappears.
private struct SettingTitle<Value: Equatable>: View {
    let title: String
    let value: Value
    var confirmed: Bool?
    @State private var previous: Value?
    @State private var saved = false

    var body: some View {
        HStack {
            Text(title).font(.rowTitle)
            Spacer(minLength: 0)
            if confirmed ?? saved { Glyph(.tick, size: 13).foregroundStyle(Palette.ok).accessibilityLabel("Changed") }
        }
        .task(id: value) {
            saved = previous != nil && previous != value
            previous = value
            if saved {
                try? await Task.sleep(for: .milliseconds(1400))
                if !Task.isCancelled { saved = false }
            }
        }
    }
}

struct SettingSwitchRow: View {
    let title: String
    let isOn: Bool
    var isTicked: Bool?
    var set: (Bool) -> Void = { _ in }

    var body: some View {
        HStack(spacing: Metrics.Spacing.m) {
            SettingTitle(title: title, value: isOn, confirmed: isTicked)
            RowSwitch(title: title, isOn: isOn, set: set)
        }
        .frame(minHeight: Metrics.tapTarget + Metrics.Spacing.s)
    }
}

/// Pills filling one row side by side, stacked when large text does not fit them.
struct PillRow<Pills: View>: View {
    @ViewBuilder var pills: Pills

    var body: some View {
        ViewThatFits(in: .horizontal) {
            HStack(spacing: Metrics.Spacing.s) { pills }
            VStack(spacing: Metrics.Spacing.s) { pills }
        }
    }
}

/// A value pill row: the title and its choices as pills, the chosen one filled.
struct SettingValueRow: View {
    let title: String
    let choices: [String]
    let selection: String
    var isTicked: Bool?
    var set: (String) -> Void = { _ in }

    var body: some View {
        VStack(alignment: .leading, spacing: Metrics.Spacing.s) {
            SettingTitle(title: title, value: selection, confirmed: isTicked)
            PillRow { pills }
        }
        .padding(.vertical, Metrics.Spacing.m)
    }

    private var pills: some View {
        ForEach(choices, id: \.self) { choice in
            Button(choice) { set(choice) }
                .buttonStyle(.pill(choice == selection ? .filled : .quiet, size: .row))
                .accessibilityAddTraits(choice == selection ? .isSelected : [])
                .frame(maxWidth: .infinity)
        }
    }
}

/// A change Life offers as a question, with its two answers.
struct OfferBlock: View {
    let question: String
    var answers = ["Yes", "No"]
    var say: (String) -> Void = { _ in }

    var body: some View {
        VStack(alignment: .leading, spacing: Metrics.Spacing.m) {
            Text(question).font(.body15)
            QuestionBlock(answers: answers, recommended: answers.first, say: say)
        }
    }
}
