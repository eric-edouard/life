import LifeAppCore
import LifeWire
import SwiftUI

/// The page's foot (the design's `.foot`): Back, one dot per live step with the current one longer, and the one cream
/// answer.
struct SetupFoot: View {
    let setup: Setup
    let answer: String?
    var isAnswerOn = true
    var isAnswerCream = true
    let act: () -> Void
    @Environment(\.accessibilityReduceMotion) private var still

    private func isActiveStep(_ dot: SetupStep, in steps: [SetupStep]) -> Bool {
        dot == setup.step || (dot == .sources && setup.step == .messaging && !steps.contains(.messaging))
    }

    private var stepPositionLabel: String {
        let steps = setup.progressSteps
        let total = max(1, steps.count)
        let index = (steps.firstIndex(where: { isActiveStep($0, in: steps) }) ?? 0) + 1
        return "Step \(index) of \(total)"
    }

    var body: some View {
        let steps = setup.progressSteps
        HStack(spacing: Brand.Spacing.m) {
            if setup.canGoBack {
                back.disabled(
                    setup.startingBackup || setup.savingFar || setup.sourceProgress != nil || setup.isAIBusy
                        || setup.voice.isSaving || setup.moveBusy != nil)
            }
            if steps.count > 1 {
                HStack(spacing: Brand.Spacing.compact) {
                    ForEach(steps, id: \.self) { step in
                        let isActive = isActiveStep(step, in: steps)
                        Brand.pill
                            .fill(isActive ? Brand.fg : Brand.tint)
                            .frame(
                                width: isActive ? Brand.Size.progressCurrentWidth : Brand.Size.progressDot,
                                height: Brand.Size.progressDot)
                    }
                }
                .frame(maxWidth: .infinity, alignment: .leading)
                .animation(still ? nil : Brand.Motion.standard, value: setup.step)
                .accessibilityElement(children: .ignore)
                .accessibilityLabel(stepPositionLabel)
            } else {
                Spacer(minLength: Brand.Size.none)
            }
            if setup.step == .sources {
                QuietChip(words: "Set up later") { setup.skipAppsToBackup() }
                    .disabled(setup.sourceProgress != nil)
            }
            if setup.step == .sources && setup.hasFreshTickedSources {
                Chip(words: "Skip for now") { setup.skipSources() }
                    .disabled(setup.sourceProgress != nil)
            }
            if setup.step == .far && setup.hasReadableConnectedInput
                && setup.aiIntegration?.howFarBack?.choices.isEmpty == false
            {
                QuietChip(words: "Skip for now") { setup.advance() }
                    .disabled(setup.savingFar)
            }
            // Not while a key waits to be saved: setup can't end over it.
            if setup.step == .backup && setup.backupKey == nil && setup.backupRepository == nil && !setup.isKeyUnread {
                Chip(words: "Skip for now") { setup.advance() }.disabled(setup.startingBackup)
            }
            if setup.step == .computerScreen, setup.canLeaveScreenOff {
                QuietChip(words: "Not now", act: leaveScreenOff).disabled(setup.isSavingScreen)
            }
            if setup.step == .unlock, setup.canLeaveUnlockOff {
                QuietChip(words: "Not now", act: leaveUnlockOff).disabled(setup.isSavingUnlock)
            }
            if setup.step == .voice, let quiet = setup.voiceQuietAnswer {
                QuietChip(words: quiet) { setup.leaveVoiceScreen() }.disabled(setup.voice.isSaving)
            }
            if let answer {
                if isAnswerCream {
                    Button(answer, action: act).buttonStyle(CreamButton()).disabled(!isAnswerOn)
                } else {
                    Chip(words: answer, act: act).disabled(!isAnswerOn)
                }
            }
        }
        .padding(.top, Brand.Spacing.m)
    }

    private func leaveScreenOff() {
        Task { await setup.leaveScreenOff() }
    }

    private func leaveUnlockOff() {
        Task { await setup.leaveUnlockOff() }
    }

    /// A step back: a circle of cream at a tenth, its chevron alone.
    private var back: some View {
        Button {
            setup.back()
        } label: {
            Image(systemName: "chevron.left")
                .font(Brand.system(size: Brand.TextSize.body, weight: .semibold))
                .frame(width: Brand.Size.tapTarget, height: Brand.Size.tapTarget)
                .background(Brand.tint, in: Circle())
        }
        .buttonStyle(.plain)
        .accessibilityLabel("Back")
    }
}
