import LifeNavigation
import LifeOnboarding
import LifeUI
import LifeWire
import SwiftUI

/// How a page of the walk is left: on to the next, or for later, and then it isn't asked again before the end.
enum DayLeave { case next, later }

/// A moment whose switch is at the computer: what it gives, then the computer's own window with what to do there, then
/// done.
struct ComputerMomentPage<Picture: View>: View {
    struct Words {
        let title, lead, done, doneLead: String
    }

    let words: Words
    /// The computer's step, by id.
    let step: String
    let isLit: Bool
    let leave: (DayLeave) -> Void
    @ViewBuilder let picture: (Bool) -> Picture
    @State private var isAtComputer = false

    var body: some View {
        ZStack {
            if isAtComputer, !isLit {
                DayAtComputer(step: step) { isAtComputer = false }.transition(Motion.fade)
            } else {
                DayPage(title: isLit ? words.done : words.title, lead: isLit ? words.doneLead : words.lead) {
                    picture(isLit)
                } foot: {
                    if isLit {
                        DayButton(title: "Next") { leave(.next) }
                    } else {
                        DayButton(title: "Open it on my computer") { isAtComputer = true }
                    }
                }
                .transition(Motion.fade)
            }
        }
        .motion(Motion.onboardingStep, value: isAtComputer && !isLit)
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
