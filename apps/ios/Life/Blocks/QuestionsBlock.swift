import LifeThreadState
import LifeUI
import LifeWire
import SwiftUI

/// What he can do with the questions of one answer: every tap changes `LifeThread`, never sends by itself.
struct QuestionTurn {
    let asked: [AskedQuestion]
    var answer: (_ question: Int, _ words: String) -> Void = { _, _ in }
    var reopen: (_ question: Int) -> Void = { _ in }
    /// "Something else": the field takes his own words as the answer.
    var writeOwn: (_ question: Int) -> Void = { _ in }
    /// The open question's place in the thread: scrolled just enough to stand above the field.
    var keepInView: (CGRect) -> Void = { _ in }
}

/// Life's questions inside its answer (`docs/design/2026-12-23-questions-in-chat/`): all of them show and one is open.
/// Single-choice rows look and act like one-tap action cards (no checkboxes, trailing chevron that flashes a tick on
/// tap); multi-choice (`several: true`) uses square checkboxes and an explicit sage green Confirm button. One plain
/// question keeps its two pills (`QuestionBlock`).
struct QuestionsBlock: View {
    private struct Pick: Equatable {
        let question: Int
        let answer: String
    }
    /// Where VoiceOver goes: a question's words, or its first answer when it has none of its own.
    private struct Spot: Hashable {
        let question: Int
        var answer: String?
    }
    private final class Place { var frame = CGRect.zero }

    /// The filled circle shows for a moment before its question folds; the answer is kept at the tap.
    private static let foldsAfter: Duration = .milliseconds(340)
    private static let singleTickSize: CGFloat = 16
    private static let chevronSize: CGFloat = 14
    private static let confirmTickSize: CGFloat = 15
    private static let halfTurn: Double = 180

    let turn: QuestionTurn
    /// The question he opened himself, else the next one waiting.
    @State private var opened: Int?
    @State private var filled: Pick?
    @State private var ticked: [Int: Set<String>] = [:]
    /// The last one answered here: "Change" stands on its line.
    @State private var latest: Int?
    @State private var place = Place()
    @AccessibilityFocusState private var focused: Spot?
    @Environment(\.dynamicTypeSize) private var size
    @ScaledMetric private var nameWidth = Metrics.Question.name

    private var waiting: [AskedQuestion] { turn.asked.filter { $0.state == .open } }
    private var current: Int? {
        if let filled { return filled.question }
        if let opened, waiting.contains(where: { $0.id == opened }) { return opened }
        return (waiting.first { $0.id > latest ?? -1 } ?? waiting.first)?.id
    }
    private var changeable: Int? {
        latest
            ?? turn.asked.last {
                if case .answered = $0.state { true } else { false }
            }?.id
    }

    var body: some View {
        VStack(alignment: .leading, spacing: Metrics.Spacing.zero) {
            ForEach(turn.asked) { asked in
                if asked.id == current {
                    open(asked).onGeometryChange(for: CGRect.self) {
                        $0.frame(in: .named(ThreadView.stack))
                    } action: {
                        place.frame = $0
                    }
                } else {
                    switch asked.state {
                    case .open: closed(asked)
                    case .answered(let words):
                        line(asked, words: words, act: "Change", isActShown: asked.id == changeable)
                    case .settled(let how):
                        line(asked, words: how ?? "No longer needed", act: "Not right?", isActShown: true)
                    }
                }
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .motion(Motion.rise, value: turn.asked)
        .motion(Motion.rise, value: filled)
        .onChange(of: turn.asked) { old, new in answered(old, new) }
        .onChange(of: filled) { old, new in
            if let old, new == nil { fold(old.question) }
        }
    }

    // MARK: The open question

    @ViewBuilder private func open(_ asked: AskedQuestion) -> some View {
        let question = asked.question
        VStack(alignment: .leading, spacing: Metrics.Spacing.compact) {
            if let words = question.question {
                Text(words).font(.rowTitle).fixedSize(horizontal: false, vertical: true)
                    .padding(.vertical, Metrics.Spacing.row)
                    .accessibilityAddTraits(.isHeader)
                    .accessibilityFocused($focused, equals: Spot(question: asked.id))
            }
            if question.isPlain {
                QuestionBlock(answers: question.answers.map(\.answer), recommended: question.recommended) {
                    turn.answer(asked.id, $0)
                }
            } else {
                if question.isSeveral {
                    Text("Pick one or more").font(.meta).foregroundStyle(Palette.muted)
                }
                ForEach(question.answers, id: \.answer) { answer in row(answer, of: asked) }
                lastRow(asked)
            }
        }
        .appears(Motion.fade)
    }

    private func row(_ answer: LifeBlock.Question.Answer, of asked: AskedQuestion) -> some View {
        let question = asked.question
        let isOn =
            question.isSeveral
            ? ticks(asked).contains(answer.answer)
            : filled.map { $0 == Pick(question: asked.id, answer: answer.answer) } ?? (asked.picked == answer.answer)
        let multiLayout =
            size.isAccessibilitySize
            ? AnyLayout(VStackLayout(alignment: .leading, spacing: Metrics.Spacing.m))
            : AnyLayout(HStackLayout(alignment: .top, spacing: Metrics.Spacing.m))
        return Button {
            question.isSeveral ? tick(answer.answer, of: asked) : choose(answer.answer, of: asked)
        } label: {
            rowLabel(answer, of: question, isOn: isOn, multiLayout: multiLayout)
        }
        .buttonStyle(SpringPressStyle(pressedScale: Metrics.Question.pressed))
        .accessibilityElement(children: .combine)
        .accessibilityAddTraits(isOn ? .isSelected : [])
        .accessibilityHint(question.isSeveral ? "Checkbox" : "Chooses this answer")
        .accessibilityFocused(
            $focused,
            equals: Spot(
                question: asked.id,
                answer: question.question == nil && answer == question.answers.first ? nil : answer.answer))
    }

    private func rowLabel(
        _ answer: LifeBlock.Question.Answer, of question: LifeBlock.Question, isOn: Bool, multiLayout: AnyLayout
    ) -> some View {
        Group {
            if question.isSeveral {
                multiLayout {
                    AnswerMark(isOn: isOn)
                    answerWords(answer, of: question)
                }
            } else {
                HStack(alignment: .center, spacing: Metrics.Spacing.m) {
                    answerWords(answer, of: question)
                    Spacer(minLength: Metrics.Spacing.zero)
                    if isOn {
                        Glyph(.tick, size: Self.singleTickSize).foregroundStyle(Palette.ok)
                    } else {
                        Glyph(.back, size: Self.chevronSize).rotationEffect(.degrees(Self.halfTurn))
                            .foregroundStyle(Palette.faint)
                    }
                }
            }
        }
        .multilineTextAlignment(.leading)
        .padding(.horizontal, Metrics.Spacing.content).padding(.vertical, Metrics.Spacing.m)
        .frame(maxWidth: .infinity, alignment: .leading)
        .card(isOn ? Palette.glass : question.isSeveral ? Palette.wash : Palette.tint)
        .contentShape(.rect)
    }

    private func answerWords(_ answer: LifeBlock.Question.Answer, of question: LifeBlock.Question) -> some View {
        VStack(alignment: .leading, spacing: Metrics.Spacing.optical) {
            ViewThatFits(in: .horizontal) {
                HStack(alignment: .firstTextBaseline, spacing: Metrics.Spacing.s) {
                    title(answer, of: question, isBeside: true)
                }
                VStack(alignment: .leading, spacing: Metrics.Spacing.optical) { title(answer, of: question) }
            }
            if let why = answer.why {
                Text(why).font(.body15).foregroundStyle(Palette.muted)
                    .fixedSize(horizontal: false, vertical: true)
            }
        }
    }

    @ViewBuilder private func title(
        _ answer: LifeBlock.Question.Answer, of question: LifeBlock.Question, isBeside: Bool = false
    ) -> some View {
        Text(answer.answer).font(.rowTitle).fixedSize(horizontal: false, vertical: true)
        if answer.answer == question.recommended {
            if isBeside { Spacer(minLength: Metrics.Spacing.zero) }
            Text("Suggested").font(.heading).foregroundStyle(Palette.ai)
        }
    }

    private func lastRow(_ asked: AskedQuestion) -> some View {
        let layout =
            size.isAccessibilitySize
            ? AnyLayout(VStackLayout(alignment: .leading, spacing: Metrics.Spacing.s))
            : AnyLayout(HStackLayout(spacing: Metrics.Spacing.m))
        return layout {
            Button {
                turn.writeOwn(asked.id)
                turn.keepInView(place.frame)
            } label: {
                HStack(spacing: Metrics.Spacing.m) {
                    Glyph(.pencil)
                    Text("Something else").font(.bodyStrong)
                }
                .foregroundStyle(Palette.muted)
                .padding(.horizontal, Metrics.Spacing.content)
                .frame(minHeight: Metrics.tapTarget).contentShape(.rect)
            }
            .buttonStyle(.plain)
            if asked.question.isSeveral {
                if !size.isAccessibilitySize { Spacer(minLength: Metrics.Spacing.zero) }
                confirmControl(for: asked)
            }
        }
    }

    @ViewBuilder private func confirmControl(for asked: AskedQuestion) -> some View {
        let picked = ticks(asked)
        if picked.isEmpty {
            Button("None of these") {
                turn.answer(asked.id, "None of these")
            }
            .buttonStyle(PillStyle(kind: .quiet, size: .compact, isCompactWidth: true))
        } else {
            Button {
                turn.answer(asked.id, asked.question.words(ticked: picked))
            } label: {
                HStack(spacing: Metrics.Spacing.xs) {
                    Glyph(.tick, size: Self.confirmTickSize)
                    Text(picked.count == 1 ? "Confirm" : "Confirm (\(picked.count))")
                }
            }
            .buttonStyle(PillStyle(kind: .done, size: .compact, isCompactWidth: true))
        }
    }

    // MARK: The others

    /// One that waits: its words, which open it.
    private func closed(_ asked: AskedQuestion) -> some View {
        Button {
            show(asked.id)
        } label: {
            HStack(spacing: Metrics.Spacing.row) {
                Text(asked.question.question ?? "").font(.titleLight).multilineTextAlignment(.leading)
                    .fixedSize(horizontal: false, vertical: true)
                Spacer(minLength: Metrics.Spacing.zero)
                Glyph(.fold, size: 16).rotationEffect(.degrees(180))
            }
            .foregroundStyle(Palette.muted)
            .padding(.vertical, Metrics.Spacing.s)
            .frame(minHeight: Metrics.tapTarget).contentShape(.rect)
        }
        .buttonStyle(.plain)
        .accessibilityHint("Opens this question")
        .appears(Motion.fade)
    }

    /// One answered or settled: a tick, its name and the answer. The whole line opens it again.
    private func line(_ asked: AskedQuestion, words: String, act: String, isActShown: Bool) -> some View {
        // With nothing left to answer, several shrink to a summary.
        let isSummary = !asked.isAlone && waiting.isEmpty
        let layout =
            size.isAccessibilitySize
            ? AnyLayout(VStackLayout(alignment: .leading, spacing: Metrics.Spacing.xs))
            : AnyLayout(HStackLayout(alignment: .firstTextBaseline, spacing: Metrics.Spacing.row))
        return Button {
            turn.reopen(asked.id)
            show(asked.id)
        } label: {
            layout {
                HStack(alignment: .firstTextBaseline, spacing: Metrics.Spacing.row) {
                    Glyph(.tick, size: isSummary ? 15 : 18).foregroundStyle(Palette.ok)
                        .alignmentGuide(.firstTextBaseline) { $0[.bottom] - $0.height * Metrics.Question.tickDrop }
                    if !size.isAccessibilitySize {
                        name(of: asked).frame(width: asked.isAlone ? nil : nameWidth, alignment: .leading)
                    }
                }
                if size.isAccessibilitySize { name(of: asked) }
                Text(words).font(isSummary ? .bodyStrong : .rowTitle).multilineTextAlignment(.leading)
                    .fixedSize(horizontal: false, vertical: true)
                    .frame(maxWidth: .infinity, alignment: .leading)
                if isActShown { Text(act).font(.bodyStrong).foregroundStyle(Palette.muted) }
            }
            .padding(.vertical, isSummary ? Metrics.Spacing.xs : Metrics.Spacing.row)
            .frame(minHeight: isSummary ? nil : Metrics.tapTarget).contentShape(.rect)
        }
        .buttonStyle(.plain)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel([asked.question.name, words].compactMap(\.self).joined(separator: ", "))
        .accessibilityHint(act == "Change" ? "Answered. Changes your answer" : "Life closed this. Opens it again")
        .accessibilityAddTraits(.isButton)
        .appears(Motion.fade)
    }

    @ViewBuilder private func name(of asked: AskedQuestion) -> some View {
        if !asked.isAlone, let name = asked.question.name {
            Text(name).font(waiting.isEmpty ? .body15 : .titleLight).foregroundStyle(Palette.muted)
        }
    }

    // MARK: His taps

    /// The squares ticked now, else those of the answer he opened again.
    private func ticks(_ asked: AskedQuestion) -> Set<String> {
        ticked[asked.id] ?? asked.question.ticked(in: asked.picked ?? "")
    }

    private func tick(_ answer: String, of asked: AskedQuestion) {
        ticked[asked.id] = ticks(asked).symmetricDifference([answer])
        Haptics.play(.light)
    }

    private func choose(_ answer: String, of asked: AskedQuestion) {
        guard filled == nil else { return }
        filled = Pick(question: asked.id, answer: answer)
        if waiting.count > 1 { Haptics.play(.light) }
        turn.answer(asked.id, answer)
        Task {
            do { try await Task.sleep(for: Self.foldsAfter) } catch { /* It folds at once. */  }
            filled = nil
        }
    }

    private func show(_ question: Int) {
        Motion.animate(Motion.rise) {
            opened = question
        } completion: {
            turn.keepInView(place.frame)
        }
        focused = Spot(question: question)
    }

    /// One more is answered, by a tap or in his own words: the next opens.
    private func answered(_ old: [AskedQuestion], _ new: [AskedQuestion]) {
        guard
            let now = new.first(where: { asked in
                if case .answered = asked.state { return old.first { $0.id == asked.id }?.state != asked.state }
                return false
            }), now.id != filled?.question
        else { return }
        fold(now.id)
    }

    private func fold(_ question: Int) {
        if waiting.isEmpty { Haptics.play(.success) }
        ticked[question] = nil
        Motion.animate(Motion.rise) {
            (opened, latest) = (nil, question)
        } completion: {
            if current != nil { turn.keepInView(place.frame) }
        }
        focused = current.map { Spot(question: $0) }
    }
}

/// A multi-select checkbox square, filled with a tick.
private struct AnswerMark: View {
    let isOn: Bool
    @ScaledMetric private var side = Metrics.Question.mark

    var body: some View {
        let shape = RoundedRectangle(cornerRadius: side * Metrics.Question.squareCorner, style: .continuous)
        ZStack {
            if isOn {
                shape.fill(Palette.fg)
                Glyph(.tick, size: side * Metrics.Question.tick).foregroundStyle(Palette.on)
            } else {
                shape.strokeBorder(Palette.faint, lineWidth: Metrics.Question.ring)
            }
        }
        .frame(width: side, height: side)
        .accessibilityHidden(true)
    }
}
