import LifeNavigation
import LifeThreadState
import LifeUI
import SwiftUI

/// Life's Face ID check confirmed in place on his live answer (`InlineFaceID`): the system sheet opens on tap,
/// only while the app is active; passed, the glyph becomes a tick and the row fades; not passed, one Try again.
struct InlineFaceIDRow: View {
    let live: LiveAnswer

    var body: some View {
        // One row per check: a second check in the same turn starts fresh and prompts again.
        if let check = live.faceID { InlineFaceIDCheckRow(live: live, ref: check.ref).id(check.ref) }
    }
}

private struct InlineFaceIDCheckRow: View {
    let live: LiveAnswer
    let ref: String

    @Environment(LifeStore.self) private var life
    @Environment(\.scenePhase) private var scenePhase
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var isGone = false
    /// Read once, off the main actor, when the check appears: never on a streaming answer's redraws.
    @State private var method: InlineFaceID.Method?

    var body: some View {
        if let check = live.faceID, check.ref == ref, !isGone {
            VStack(alignment: .leading, spacing: Metrics.Spacing.s) {
                HStack(spacing: Metrics.Spacing.s) {
                    Image(systemName: check.phase == .verified ? "checkmark" : (method ?? .faceID).symbol)
                        .contentTransition(.symbolEffect(.replace))
                        .symbolEffect(
                            .pulse, options: .repeating, isActive: check.phase == .confirming && !reduceMotion
                        )
                        .foregroundStyle(check.phase == .notConfirmed ? Palette.muted : Palette.fg)
                        .opacity(method == nil ? 0 : 1)
                        .accessibilityHidden(true)
                    Text(line(check.phase))
                        .foregroundStyle(check.phase == .confirming ? Palette.muted : Palette.fg)
                        .contentTransition(.opacity)
                        .accessibilityIdentifier(AID.faceIDLine)
                    if check.phase == .waiting || check.phase == .notConfirmed {
                        Button(check.phase == .waiting ? "Confirm" : "Try again") { confirmIfReady() }
                            .buttonStyle(.glass)
                            .controlSize(.small)
                            .accessibilityIdentifier(AID.faceIDTryAgain)
                            .transition(.opacity.combined(with: .scale(scale: 0.9)))
                    }
                }
                if check.phase == .notConfirmed, let refusal = check.refusal, refusal.hasRemedy {
                    Text(refusal.line(setPasscode: PhoneServices.setPasscode))
                        .foregroundStyle(Palette.flag)
                        .fixedSize(horizontal: false, vertical: true)
                        .transition(Motion.fade)
                }
            }
            .font(.line)
            .frame(maxWidth: .infinity, alignment: .leading)
            .animation(Motion.standard, value: check.phase)
            .haptic(.success, trigger: check.phase) { _, new in new == .verified }
            .haptic(.error, trigger: check.phase) { _, new in new == .notConfirmed }
            .transition(Motion.fade)
            .task { method = await LifeStore.ownerCheckMethod() }
            .onChange(of: check.phase) { _, phase in
                if phase == .verified { fadeSoon() }
            }
        }
    }

    private func line(_ phase: InlineFaceID.Phase) -> String {
        switch phase {
        case .waiting: "Confirm it’s you"
        case .confirming: "Confirming it’s you"
        case .verified: "Verified"
        case .notConfirmed: "Not confirmed"
        }
    }

    /// Runs the check once while confirming and the app is in front. Unstructured: the system sheet makes the app
    /// inactive, which must never cancel the check it opened.
    private func confirmIfReady() {
        guard scenePhase == .active, live.faceID?.ref == ref, live.faceID?.begin() == true, let check = live.faceID
        else { return }
        Task {
            let (isVerified, refusal) = await life.confirmInline(check)
            // A newer check replaced this one meanwhile: its outcome is not this one's.
            if live.faceID?.ref == check.ref { live.faceID?.ended(isVerified: isVerified, refusal: refusal) }
        }
    }

    private func fadeSoon() {
        Task {
            try? await Task.sleep(for: .seconds(0.8))
            withAnimation(Motion.standard) { isGone = true }
        }
    }
}
