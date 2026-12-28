import LifeReadState
import LifeUI
import SwiftUI

/// Native Liquid Glass bottom bar replacing `AskField` while the paired computer is moving:
/// explains Ask Life is paused, keeps local recordings visible, and launches the pairing scanner
/// or manual code entry directly without hunting through Settings or unpairing first.
struct HostMovePausedBar: View {
    @Environment(SyncStore.self) private var sync
    let onConnect: () -> Void
    let onManualCode: () -> Void

    private var recordingsNote: String {
        if sync.summary.uploading {
            return
                "Voice recordings are waiting safely on this \(DestinationCopy.device) to sync once your new computer connects."
        }
        return "Local voice recordings stay safe on this \(DestinationCopy.device) until your new computer connects."
    }

    var body: some View {
        VStack(alignment: .leading, spacing: Metrics.Spacing.m) {
            VStack(alignment: .leading, spacing: Metrics.Spacing.xs) {
                Text("Moving your Life")
                    .font(.lineStrong)
                    .foregroundStyle(Palette.fg)
                Text(HostMoveState.pausedMessage)
                    .font(.line)
                    .foregroundStyle(Palette.muted)
                    .fixedSize(horizontal: false, vertical: true)
                Text(recordingsNote)
                    .font(.caption)
                    .foregroundStyle(Palette.muted)
                    .fixedSize(horizontal: false, vertical: true)
            }
            VStack(spacing: Metrics.Spacing.s) {
                Button(HostMoveState.connectActionTitle, action: onConnect)
                    .buttonStyle(.pill(.filled))
                Button("I see a code", action: onManualCode)
                    .buttonStyle(.pill(.quiet))
            }
        }
        .padding(Metrics.Spacing.l)
        .frame(maxWidth: .infinity, alignment: .leading)
        .glassEffect(.bar, in: .rect(cornerRadius: Metrics.Radius.sheet, style: .continuous))
        .padding(.horizontal, Metrics.Spacing.l)
        .accessibilityElement(children: .contain)
    }
}
