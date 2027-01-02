import LifeWire
import LifeUI
import SwiftUI

/// A section's Mac steps, each with its status as Life reads it: done calm, waiting subtle, needed or broken in `flag`
/// with "On your computer", which opens it there.
struct MacStepRows: View {
    let steps: [MacStep]
    let words: MacStepWords
    @Environment(LifeReachability.self) private var reachability
    @Environment(LifeSettingsActions.self) private var settingsActions
    @Environment(OutsideThreadDoor.self) private var door: OutsideThreadDoor?
    @State private var opening: String?
    @State private var failure: String?

    var body: some View {
        VStack(alignment: .leading, spacing: Metrics.Spacing.l) {
            ForEach(steps) { step in
                VStack(alignment: .leading, spacing: Metrics.Spacing.xs) {
                    HStack(alignment: .firstTextBaseline, spacing: Metrics.Spacing.s) {
                        Text(step.label).font(.rowTitle).foregroundStyle(Palette.fg)
                        Spacer(minLength: 0)
                        if let word = words.word(step.status) {
                            Text(word).font(.line).foregroundStyle(color(step.status))
                        }
                    }
                    if let caption = step.caption { Text(caption).font(.line).foregroundStyle(Palette.muted) }
                    if step.status.needsHim || step.canOpen {
                        HStack(spacing: Metrics.Spacing.s) {
                            Button {
                                open(step)
                            } label: {
                                Text(label(step)).foregroundStyle(step.status.needsHim ? Palette.flag : Palette.fg)
                            }
                            .buttonStyle(.pill(.quiet, size: .compact, isBusy: opening == step.id)).fixedSize()
                            .accessibilityIdentifier(AID.macStep(step.id))
                            if !step.signsInHere {
                                Text(words.buttonCaption).font(.line).foregroundStyle(Palette.muted)
                            }
                        }
                        .padding(.top, Metrics.Spacing.xs)
                    }
                }
            }
            if let failure { Text(failure).font(.line).foregroundStyle(Palette.flag) }
        }
        .disabled(reachability.isOutOfReach)
    }

    private func label(_ step: MacStep) -> String {
        if step.signsInHere { return "Sign in" }
        return step.status.needsHim ? words.button : GlanceCopy.open
    }

    private func color(_ status: MacStep.Status) -> Color {
        switch status {
        case .needed, .broken: Palette.flag
        case .waiting: Palette.faint
        case .done, .unknown: Palette.muted
        }
    }

    private func open(_ step: MacStep) {
        if step.signsInHere, let door {
            door.open(.settings(.setupStep(step.signInOpening)), zoom: .system)
            return
        }
        (opening, failure) = (step.id, nil)
        Task {
            failure = await settingsActions.openMacSetupStep(step.id)
            opening = nil
        }
    }
}
