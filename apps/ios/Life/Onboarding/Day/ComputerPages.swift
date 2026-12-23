import LifeOnboarding
import LifeReadState
import LifeUI
import LifeWire
import SwiftUI

/// How a page of the walk is left: on to the next, or for later, and then it isn't asked again before the end.
enum DayLeave { case next, later }

/// A moment whose switch is at the computer: what it gives, then the computer's own window with what to do there, then
/// done. Several steps follow each other, the next window opening by itself.
struct ComputerMomentPage<Picture: View, Choices: View>: View {
    struct Words {
        let title, lead, done, doneLead: String
    }

    let words: Words
    /// The computer's steps still to do, by id, in order.
    let steps: [String]
    let isLit: Bool
    let leave: (DayLeave) -> Void
    @ViewBuilder let picture: (Bool) -> Picture
    @ViewBuilder let choices: Choices
    /// Run before the first window opens: false keeps the page.
    var prepare: () async -> Bool = { true }
    @Environment(ReadStore<SettingsView>.self) private var settings
    @State private var queue: [String] = []
    @State private var isPreparing = false

    var body: some View {
        ZStack {
            if let step = queue.first {
                DayAtComputer(step: step) { advance(past: step) }
                    .id(step)
                    .transition(Motion.fade)
            } else {
                DayPage(title: isLit ? words.done : words.title, lead: isLit ? words.doneLead : words.lead) {
                    picture(isLit)
                } middle: {
                    if !isLit { choices }
                } foot: {
                    if isLit {
                        DayButton(title: "Next") { leave(.next) }
                    } else {
                        DayButton(title: "Open it on my computer", isBusy: isPreparing) { begin() }
                            .disabled(steps.isEmpty)
                    }
                }
                .transition(Motion.fade)
            }
        }
        .motion(Motion.onboardingStep, value: queue)
        .onChange(of: states) { _, states in
            if let step = queue.first, states[step] == .done { advance(past: step) }
        }
    }

    private var states: [String: SetupStep.State] {
        Dictionary((settings.value?.setupSteps ?? []).map { ($0.id, $0.state) }) { first, _ in first }
    }

    private func begin() {
        isPreparing = true
        Task {
            if await prepare() { queue = steps }
            isPreparing = false
        }
    }

    private func advance(past step: String) { queue.removeAll { $0 == step } }
}

extension ComputerMomentPage where Choices == EmptyView {
    init(
        words: Words, steps: [String], isLit: Bool, leave: @escaping (DayLeave) -> Void,
        @ViewBuilder picture: @escaping (Bool) -> Picture
    ) {
        self.init(words: words, steps: steps, isLit: isLit, leave: leave, picture: picture, choices: { EmptyView() })
    }
}

/// The computer's own window and what to do there, as Settings shows it.
private struct DayAtComputer: View {
    let step: String
    let onDone: () -> Void

    var body: some View {
        ScrollView {
            Group {
                if let step = FinishStep(rawValue: step) {
                    FinishAtComputer(step: step, opensAtOnce: true, onDone: onDone)
                } else {
                    ComputerStepView(id: step, isRepair: false, opensAtOnce: true, onDone: onDone)
                }
            }
            .padding(.horizontal, Metrics.gutter)
            .padding(.vertical, Metrics.Spacing.l)
            .frame(maxWidth: Metrics.Day.column)
            .frame(maxWidth: .infinity)
        }
        .scrollIndicators(.hidden)
        .scrollBounceBehavior(.basedOnSize)
        .dayPart(0)
    }
}

/// Night work: the computer stays awake, and a face unlocks it. Either can be left out.
struct AwakePage: View {
    /// Those of `power` and `unlock` still to do.
    let steps: [String]
    let isLit: Bool
    let leave: (DayLeave) -> Void
    @Environment(LifeStore.self) private var life
    @State private var leftOut: Set<String> = []

    var body: some View {
        ComputerMomentPage(
            words: .init(
                title: "Life works while you sleep", lead: "Your computer asks for its password for this.",
                done: "Good night, computer", doneLead: "It works for Life while you sleep."),
            steps: steps.filter { !leftOut.contains($0) }, isLit: isLit, leave: leave
        ) { isOn in
            NightPicture(isAwake: isOn || !leftOut.contains("power"))
        } choices: {
            if steps.count > 1 {
                VStack(spacing: Metrics.Spacing.s) {
                    line("power", "Stay awake at night")
                    line("unlock", "Unlock it with your face")
                }
            }
        } prepare: {
            // Switched off here is his answer: Life stops asking, and Settings has the way back.
            for step in leftOut where await life.skipSetupStep(step) != nil { return false }
            return true
        }
    }

    private func line(_ step: String, _ title: String) -> some View {
        HStack {
            Text(title).font(.rowTitle).foregroundStyle(Palette.fg)
            Spacer(minLength: Metrics.Spacing.m)
            RowSwitch(title: title, isOn: !leftOut.contains(step)) { isOn in
                if isOn { leftOut.remove(step) } else if leftOut.isEmpty { leftOut.insert(step) }
            }
        }
        .padding(.horizontal, Metrics.Spacing.l)
        .frame(minHeight: PillStyle.Size.large.rawValue)
        .background(Palette.tile, in: .rect(cornerRadius: Metrics.Radius.block))
    }
}
