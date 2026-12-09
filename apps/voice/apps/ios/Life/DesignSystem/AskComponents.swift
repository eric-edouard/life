import LifeConnector
import LifeUI
import SwiftUI

// What Life puts to him, and what he sets: the ask card, a question's answers, a draft's quick edits, a settings
// block. Words go only on an ask's and a question's answers, a confirm's two choices and a draft's chips; every other
// control is a mark, or "Later".

/// An ask's answers: the recommended one filled and full width, the rest two to a row, "Later" first and once.
/// Long labels wrap. While one is busy,
/// it keeps its fill and its spinner and the others dim.
struct AnswerPills: View {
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
    static let later = DecisionNotification.later
    /// Skip's id: no answer, the next card (a card about who someone is has it in Later's place).
    static let skip = DecisionNotification.Pill.skip

    let answers: [Answer]
    var recommended: String?
    /// The answer that sends a draft: its words, then the send arrow.
    var sends: String?
    var hasLater = true
    /// A yes/no question: answers share a row, the likelier one filled and last.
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
    @Environment(\.dynamicTypeSize) private var size

    var body: some View {
        let recommended = answers.first { $0.id == self.recommended }
        let rest =
            (hasLater && recommended?.id != Self.later ? [Answer(id: Self.later, label: UICopy.later)] : [])
            + answers.filter { $0.id != recommended?.id && !(hasLater && $0.id == Self.later) }
        let oneRow = isOneRow && !size.isAccessibilitySize
        VStack(spacing: Metrics.Spacing.s) {
            if !oneRow, let recommended {
                pill(recommended, .filled)
            }
            if oneRow {
                HStack(spacing: Metrics.Spacing.s) {
                    ForEach(rest, id: \.id) { pill($0, .quiet) }
                    if let recommended { pill(recommended, .filled) }
                }
            } else {
                // At the largest sizes each answer gets the full width: a word is never broken to fit two.
                PairsOrStack(spacing: Metrics.Spacing.s, isStacked: size.isAccessibilitySize) {
                    ForEach(rest, id: \.id) { pill($0, .quiet) }
                }
            }
        }
        .allowsHitTesting(busy == nil && confirmed == nil)
    }

    private func pill(_ answer: Answer, _ kind: PillStyle.Kind) -> some View {
        let isBusy = answer.id == busy
        let isConfirmed = answer.id == confirmed?.id
        let isDimmed = (busy != nil && !isBusy) || (confirmed != nil && !isConfirmed)
        return Group {
            if answer.id == Self.later, !laterChoices.isEmpty, !isBusy {
                Menu {
                    ForEach(laterChoices, id: \.label) { choice in Button(choice.label) { pickLater(choice) } }
                    Button(UICopy.pickTime) { pickLater(nil) }
                } label: {
                    Text(answer.label)
                }
                .menuStyle(.button)
            } else {
                answerButton(answer, isBusy: isBusy, isConfirmed: isConfirmed)
            }
        }
        .identified(identify(answer.id))
        .disabled(disabled.contains(answer.id) || isDimmed)
        .answerPill(kind, isBusy: isBusy, isDone: isConfirmed, isDimmed: isDimmed)
    }

    private func answerButton(_ answer: Answer, isBusy: Bool, isConfirmed: Bool) -> some View {
        Button {
            say(answer.id)
        } label: {
            HStack(spacing: Metrics.Spacing.s) {
                if isConfirmed {
                    Glyph(.tick, size: 14).accessibilityHidden(true)
                    Text(confirmed?.label ?? answer.label)
                } else {
                    Text(isBusy ? (busyLabel ?? answer.label) : answer.label)
                    if !isBusy, answer.id == sends { Glyph(.send, size: 14).accessibilityHidden(true) }
                }
            }
        }
    }
}

extension View {
    /// One of several answers while one is taken: the tapped one spins, then turns done; the others dim and wait.
    func answerPill(_ kind: PillStyle.Kind, isBusy: Bool, isDone: Bool, isDimmed: Bool) -> some View {
        buttonStyle(.pill(isDone ? .done : kind, size: .row, isBusy: isBusy))
            .opacity(isDimmed ? Metrics.Opacity.dim : 1)
            .animation(Motion.standard, value: isDimmed)
    }
}

/// A draft's quick edits (the card's `edits`): up to three chips under the draft, at its trailing edge, muted, then
/// `more` (the draft's own Change and Edit chips) in the same flow. A tapped edit's chip goes (`ItemRow`); the round
/// back arrow that would undo it needs the server (the lab's #1429). Its frame is the capsules', not their tap areas,
/// so the space around it is the space he sees.
struct EditChips<More: View>: View {
    let edits: [String]
    /// The chip just tapped: it shows a spinner while Life changes the draft.
    var busy: String?
    var pick: (String) -> Void = { _ in }
    @ViewBuilder var more: More
    @Environment(\.dynamicTypeSize) private var size

    /// A tap area's margin past its capsule, on each side: none at accessibility sizes, where the capsule fills it.
    private var margin: CGFloat { size.isAccessibilitySize ? 0 : (Metrics.tapTarget - Metrics.chip) / 2 }

    var body: some View {
        // A chip is never broken: at large text sizes whole chips wrap to the next line, 8 pt under the last.
        RightFlow(spacing: Metrics.Spacing.s, lineSpacing: Metrics.Spacing.s - 2 * margin) {
            ForEach(edits.prefix(3), id: \.self) { edit in
                QuietChip(edit, isMuted: true, isBusy: edit == busy) { pick(edit) }.fixedSize()
            }
            more
        }
        .frame(maxWidth: .infinity, alignment: .trailing)
        .padding(.vertical, -margin)
    }
}

extension EditChips where More == EmptyView {
    init(edits: [String], busy: String? = nil, pick: @escaping (String) -> Void = { _ in }) {
        self.init(edits: edits, busy: busy, pick: pick) { EmptyView() }
    }
}

/// Views in lines that wrap whole, each line flush right.
private struct RightFlow: Layout {
    var spacing: CGFloat
    /// Between lines.
    var lineSpacing: CGFloat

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
        let gaps: CGFloat = lineSpacing * CGFloat(max(rows.count - 1, 0))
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
            y += (sizes.map(\.height).max() ?? 0) + lineSpacing
        }
    }
}

/// Life's settings, no page: a block in its answer. Its rows act in place (a switch, a value pill), a green tick for a
/// second after one went through. Disabled (out of reach) its rows fade as one, notes included (`isFadedAsBlock`).
struct SettingsBlock<Rows: View>: View {
    @ViewBuilder var rows: Rows
    @Environment(\.isEnabled) private var isEnabled

    var body: some View {
        VStack(spacing: 0) { rows }.fadedAsBlock(!isEnabled).padding(.horizontal, Metrics.Spacing.l).card()
    }
}

extension EnvironmentValues {
    /// Inside rows fading as one while disabled (`fadedAsBlock`): each piece keeps its full colour, so the whole fades
    /// evenly and a chosen value or an on switch still reads as chosen.
    @Entry var isFadedAsBlock = false
}

extension View {
    /// Fades these rows as one block, at `Metrics.Opacity.faded`, when `isFaded`; their pieces don't fade again.
    func fadedAsBlock(_ isFaded: Bool) -> some View {
        environment(\.isFadedAsBlock, isFaded).compositingGroup().opacity(isFaded ? Metrics.Opacity.faded : 1)
    }
}

/// A setting's title, its green tick right after the words for 1.5 s once the change shows saved: `confirmed` when the
/// row's write says so (Life recorded the value on screen, never a value going back), else any change of `value`.
/// Out of reach (disabled) its block fades it with its control (`SettingsBlock`). The tick is "Saved" to VoiceOver,
/// announced as it shows, since it goes again.
private struct SettingTitle<Value: Equatable>: View {
    let title: String
    let value: Value
    var confirmed: Bool?
    @State private var previous: Value?
    @State private var isTickShown = false
    var body: some View {
        HStack(spacing: Metrics.Spacing.xs) {
            Text(title).font(.rowTitle)
            if isTickShown {
                Glyph(.tick, size: 13).foregroundStyle(Palette.ok).accessibilityLabel("Saved").transition(Motion.fade)
            }
            Spacer(minLength: 0)
        }
        .motion(Motion.standard, value: isTickShown)
        .task(id: value) {
            guard confirmed == nil else { return }
            let isChanged = previous != nil && previous != value
            previous = value
            if isChanged { await showTick() }
        }
        .task(id: confirmed) {
            guard let confirmed else { return }
            if confirmed { await showTick() } else { isTickShown = false }
        }
    }

    private func showTick() async {
        isTickShown = true
        AccessibilityNotification.Announcement("Saved").post()
        try? await Task.sleep(for: .milliseconds(1500))
        if !Task.isCancelled { isTickShown = false }
    }
}

/// A switch row: the title and its switch, and why Life refused his newest change of it, under them.
struct SettingSwitchRow: View {
    let title: String
    let isOn: Bool
    var isTicked: Bool?
    /// "Not saved: …", while his newest change shows refused.
    var refusal: String?
    var set: (Bool) -> Void = { _ in }

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            HStack(spacing: Metrics.Spacing.m) {
                SettingTitle(title: title, value: isOn, confirmed: isTicked)
                RowSwitch(title: title, isOn: isOn, set: set)
            }
            .frame(minHeight: Metrics.tapTarget + Metrics.Spacing.s)
            if let refusal { TapLine(state: .refused(refusal)).padding(.bottom, Metrics.Spacing.m) }
        }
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

/// A value pill row: the title and its choices as pills, the chosen one filled, what the choice does in one muted
/// line under them when it isn't plain from its name, and why Life refused his newest pick, under that.
struct SettingValueRow: View {
    let title: String
    let choices: [String]
    let selection: String
    var isTicked: Bool?
    /// What the chosen value does ("One row per person, their chats merged").
    var note: String?
    /// "Not saved: …", while his newest pick shows refused.
    var refusal: String?
    var set: (String) -> Void = { _ in }

    var body: some View {
        VStack(alignment: .leading, spacing: Metrics.Spacing.s) {
            SettingTitle(title: title, value: selection, confirmed: isTicked)
            PillRow { pills }
            if let note {
                // Swapped at once: an old note fading out under the new one would draw both.
                Text(note).font(.line).foregroundStyle(Palette.muted).contentTransition(.identity)
            }
            if let refusal { TapLine(state: .refused(refusal)) }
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
