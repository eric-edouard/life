import LifeThreadState
import LifeUI
import SwiftUI

/// Life's Face ID check confirmed in place on his live answer (`InlineFaceID`): the system sheet opens at once, no tap,
/// only while the app is active; passed, the glyph becomes a tick and the row fades; not passed, one Try again.
struct InlineFaceIDRow: View {
    let live: LiveAnswer

    @Environment(LifeStore.self) private var life
    @Environment(\.scenePhase) private var scenePhase
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var isGone = false
    private let method = LifeStore.ownerCheckMethod

    var body: some View {
        if let check = live.faceID, !isGone {
            HStack(spacing: Metrics.Spacing.s) {
                Image(systemName: check.phase == .verified ? "checkmark" : method.symbol)
                    .contentTransition(.symbolEffect(.replace))
                    .symbolEffect(.pulse, options: .repeating, isActive: check.phase == .confirming && !reduceMotion)
                    .foregroundStyle(check.phase == .notConfirmed ? Palette.muted : Palette.fg)
                    .accessibilityHidden(true)
                Text(line(check.phase))
                    .foregroundStyle(check.phase == .confirming ? Palette.muted : Palette.fg)
                    .contentTransition(.opacity)
                    .accessibilityIdentifier(AID.faceIDLine)
                if check.phase == .notConfirmed {
                    Button("Try again") { live.faceID?.retry() }
                        .buttonStyle(.glass)
                        .controlSize(.small)
                        .accessibilityIdentifier(AID.faceIDTryAgain)
                        .transition(.opacity.combined(with: .scale(scale: 0.9)))
                }
            }
            .font(.line)
            .frame(maxWidth: .infinity, alignment: .leading)
            .animation(Motion.standard, value: check.phase)
            .sensoryFeedback(.success, trigger: check.phase) { _, new in new == .verified }
            .sensoryFeedback(.error, trigger: check.phase) { _, new in new == .notConfirmed }
            .transition(Motion.fade)
            .onAppear(perform: confirmIfReady)
            .onChange(of: scenePhase) { confirmIfReady() }
            .onChange(of: check.phase) { _, phase in
                if phase == .verified { fadeSoon() } else { confirmIfReady() }
            }
        }
    }

    private func line(_ phase: InlineFaceID.Phase) -> String {
        switch phase {
        case .confirming: "Confirming it’s you"
        case .verified: "Verified"
        case .notConfirmed: "Not confirmed"
        }
    }

    /// Runs the check once while confirming and the app is in front. Unstructured: the system sheet makes the app
    /// inactive, which must never cancel the check it opened.
    private func confirmIfReady() {
        guard scenePhase == .active, live.faceID?.begin() == true, let check = live.faceID else { return }
        Task {
            let isVerified = await life.confirmInline(check)
            live.faceID?.ended(isVerified: isVerified)
        }
    }

    private func fadeSoon() {
        Task {
            try? await Task.sleep(for: .seconds(0.8))
            withAnimation(Motion.standard) { isGone = true }
        }
    }
}
