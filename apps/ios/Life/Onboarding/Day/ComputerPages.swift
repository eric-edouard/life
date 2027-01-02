import LifeSettingsMeta
import LifeNavigation
import LifeOnboarding
import LifeReadState
import LifeUI
import LifeWire
import SwiftUI

/// How a page of the walk is left: on to the next, or for later, and then it isn't asked again before the end.
enum DayLeave { case next, later }

struct ComputerMomentWords {
    let title, lead, done, doneLead: String

    static let speech = Self(
        title: "Turn speech into words", lead: "Your computer needs a service for this.\nPick one there, once.",
        done: "Speech becomes words", doneLead: "Next, your voice.")
}

/// A moment whose switch is at the computer: what it gives, then the computer's own window with what to do there, then
/// done.
struct ComputerMomentPage<Picture: View>: View {
    let words: ComputerMomentWords
    /// The computer's step, by id.
    let step: String
    let isLit: Bool
    let leave: (DayLeave) -> Void
    @ViewBuilder let picture: (Bool) -> Picture
    @Environment(LifeSettingsActions.self) private var settingsActions
    @Environment(ReadStore<SettingsView>.self) private var settings
    @State private var isAtComputer = false
    @State private var isTurningOn = false

    var body: some View {
        let isThere = isAtComputer && !isLit
        DaySwap(id: isThere, value: isThere) { isThere in
            if isThere {
                DayAtComputer(step: step) { isAtComputer = false }
            } else {
                DayPage(title: isLit ? words.done : words.title, lead: isLit ? words.doneLead : words.lead) {
                    picture(isLit)
                } foot: {
                    if isLit {
                        DayButton(title: "Next") { leave(.next) }
                    } else {
                        DayButton(
                            title: ComputerSignInOffer.steps.contains(step) ? "Sign in" : "Open it on my computer",
                            isBusy: isTurningOn
                        ) { go() }
                    }
                }
            }
        }
    }

    /// Never sleep turned off earlier has no window to open: this tap turns it back on first.
    private func go() {
        let never = step == FinishStep.neverSleep.rawValue ? settings.value?.setting("host.neverSleep") : nil
        guard let never, never.value.isOn == false else {
            isAtComputer = true
            return
        }
        isTurningOn = true
        Task {
            _ = await settingsActions.changeSetting(never, to: .bool(true), confirmed: true)
            await settingsActions.refreshSettings()
            (isTurningOn, isAtComputer) = (false, true)
        }
    }
}

/// The computer's own window and what to do there, as Settings shows it, laid out as this page's own.
private struct DayAtComputer: View {
    let step: String
    let onDone: () -> Void

    var body: some View {
        Group {
            if let step = FinishStep(rawValue: step) {
                FinishAtComputer(step: step, opensAtOnce: true, onDone: onDone)
            } else {
                ComputerStepView(id: step, isRepair: false, opensAtOnce: true, onDone: onDone)
            }
        }
        .environment(\.isSetupDay, true)
    }
}
