import LifeThreadState
import LifeUI
import LifeWire
import SwiftUI

/// What he can do with the questions of one answer: every tap sends immediately through `LifeThread`.
struct QuestionTurn {
    let asked: [AskedQuestion]
    /// Live thread for observing active reply progress without re-rendering surrounding turns on each step.
    var thread: LifeThread?
    /// True when the reply turn sits directly below this answer in the thread (no later turns in between).
    var hasReplyDirectlyBelow = false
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
    private static let halfTurn: Double = 180
    private static let markSize: CGFloat = 18
    private static let summaryMarkSize: CGFloat = 15

    let turn: QuestionTurn
    /// The question he opened himself, else the next one waiting.
    @State private var opened: Int?
    @State private var filled: Pick?
    @State private var foldTask: Task<Void, Never>?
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
    /// The answered question that carries the live working line directly beneath it: shown once under the last
    /// in-flight answered question whenever another question in the block is still open or the reply turn is further
    /// down the thread.
    private var inlineWorkingQuestionID: Int? {
        guard turn.thread != nil, !waiting.isEmpty || !turn.hasReplyDirectlyBelow else { return nil }
        return turn.asked.last { asked in
            guard case .answered = asked.state, asked.id != current else { return false }
            if case .working = asked.delivery { return true }
            return false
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
                        let isSummary = !asked.isAlone && waiting.isEmpty
                        let inset =
                            size.isAccessibilitySize
                            ? Metrics.Spacing.zero
                            : (isSummary ? Self.summaryMarkSize : Self.markSize) + Metrics.Spacing.row
                        VStack(alignment: .leading, spacing: Metrics.Spacing.zero) {
                            line(asked, words: words, act: "Change", isActShown: asked.id == changeable)
                            if asked.id == inlineWorkingQuestionID, case .working(let id) = asked.delivery,
                                let thread = turn.thread
                            {
                                QuestionWorkingLine(
                                    entryID: id, thread: thread, hidesOnStreamedContent: turn.hasReplyDirectlyBelow,
                                    leadingInset: inset)
                            } else if asked.delivery == .waiting, !waiting.isEmpty || !turn.hasReplyDirectlyBelow {
                                Text(UICopy.waitingForComputer)
                                    .font(.line).foregroundStyle(Palette.muted)
                                    .padding(.leading, inset)
                                    .padding(.bottom, Metrics.Spacing.s)
                                    .appears(Motion.fade)
                            }
                        }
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
        .onDisappear {
            foldTask?.cancel()
            foldTask = nil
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
                    Text(ChoiceCheckbox.pickHint).font(.meta).foregroundStyle(Palette.muted)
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
        .accessibilityValue(question.isSeveral ? (isOn ? "Selected" : "Not selected") : "")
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
                    ChoiceCheckbox(isOn: isOn)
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
            Button(ChoiceCheckbox.confirmLabel(count: picked.count)) {
                turn.answer(asked.id, asked.question.words(ticked: picked))
            }
            .buttonStyle(PillStyle(kind: .filled, size: .compact, isCompactWidth: true))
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

    /// One answered or settled: a mark reflecting delivery state (spinner while working, sage tick once settled),
    /// its name and the answer. The whole line opens it again.
    private func line(_ asked: AskedQuestion, words: String, act: String, isActShown: Bool) -> some View {
        // With nothing left to answer, several shrink to a summary.
        let isSummary = !asked.isAlone && waiting.isEmpty
        let layout =
            size.isAccessibilitySize
            ? AnyLayout(VStackLayout(alignment: .leading, spacing: Metrics.Spacing.xs))
            : AnyLayout(HStackLayout(alignment: .firstTextBaseline, spacing: Metrics.Spacing.row))
        let statusHint: String =
            if act != "Change" {
                "Life closed this. Opens it again"
            } else {
                switch asked.delivery {
                case .working: "Working on your answer. Tap to change"
                case .waiting: "Waiting for a connection. Tap to change"
                case .failed: "Not sent. Tap to change"
                case .settled: "Answered. Changes your answer"
                }
            }
        return Button {
            turn.reopen(asked.id)
            show(asked.id)
        } label: {
            layout {
                HStack(alignment: .firstTextBaseline, spacing: Metrics.Spacing.row) {
                    QuestionDeliveryMark(delivery: asked.delivery, isSummary: isSummary, thread: turn.thread)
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
        .accessibilityHint(statusHint)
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
        foldTask?.cancel()
        foldTask = Task {
            do {
                try await Task.sleep(for: Self.foldsAfter)
            } catch {
                return
            }
            guard !Task.isCancelled else { return }
            foldTask = nil
            filled = nil
            fold(asked.id)
        }
    }

    private func show(_ question: Int) {
        foldTask?.cancel()
        foldTask = nil
        filled = nil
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

/// Leading mark on an answered question line: Life's spinner while actively working, static muted mark on an
/// interrupted connection or failure, and calm sage green tick once Life answered or settled it.
private struct QuestionDeliveryMark: View {
    private static let markSize: CGFloat = 18
    private static let summaryMarkSize: CGFloat = 15
    private static let statusSize: CGFloat = 16
    private static let summaryStatusSize: CGFloat = 14

    let delivery: AskedQuestion.Delivery
    let isSummary: Bool
    let thread: LifeThread?

    var body: some View {
        let box = isSummary ? Self.summaryMarkSize : Self.markSize
        let status = isSummary ? Self.summaryStatusSize : Self.statusSize
        ZStack {
            switch delivery {
            case .settled:
                Glyph(.tick, size: box).foregroundStyle(Palette.ok)
            case .working(let id):
                let stage = thread?.live[id]?.stage
                if stage == .offline || stage == .reconnecting {
                    Glyph(.alert, size: status).foregroundStyle(Palette.muted)
                } else {
                    Spinner(size: isSummary ? .small : .regular).foregroundStyle(Palette.muted)
                }
            case .waiting:
                Glyph(.clock, size: status).foregroundStyle(Palette.muted)
            case .failed:
                Glyph(.alert, size: status).foregroundStyle(Palette.muted)
            }
        }
        .frame(width: box, height: box)
    }
}

/// Inline live step shown directly under a tapped question answer while another question in the block stays open
/// or when the reply turn sits further down the thread. Observes `thread.live[entryID]` directly so step updates
/// redraw only this line.
private struct QuestionWorkingLine: View {
    let entryID: UUID
    let thread: LifeThread
    let hidesOnStreamedContent: Bool
    let leadingInset: CGFloat

    var body: some View {
        let live = thread.live[entryID]
        if !hidesOnStreamedContent || live?.hasStreamedContent != true {
            let entry = thread.entries.first { $0.id == entryID }
            let stage = live?.stage ?? (entry?.entry != nil ? .thinking : .sending)
            StepsLine(
                verb: live?.step?.verb ?? entry?.progress?.verb,
                what: live?.step?.what ?? entry?.progress?.what ?? "",
                stage: stage,
                isCompacting: thread.isCompacting
            )
            .padding(.leading, leadingInset)
            .padding(.bottom, Metrics.Spacing.s)
            .appears(Motion.fade)
        }
    }
}
