import LifeWire
import LifeUI
import SwiftUI

/// A setting's title, its green tick right after the words for 1.5 s once the change shows saved: `confirmed` when the
/// row's write says so (Life recorded the value on screen, never a value going back), else any change of `value`.
/// Out of reach (disabled) its block fades it with its control (`SettingsBlock`). The tick is "Saved" to VoiceOver,
/// announced as it shows, since it goes again.
struct SettingTitle<Value: Equatable>: View {
    let title: String
    let value: Value
    var confirmed: Bool?
    @State private var previous: Value?
    @State private var isTickShown = false
    var body: some View {
        HStack(spacing: Metrics.Spacing.xs) {
            Text(title).font(.rowTitle)
            if isTickShown {
                Glyph(.tick, size: 13).foregroundStyle(Palette.ok).accessibilityLabel(GlanceCopy.saved).transition(
                    Motion.fade)
            }
            Spacer(minLength: 0)
        }
        .motion(Motion.standard, value: isTickShown)
        .task(id: value) {
            guard confirmed == nil else { return }
            let isChanged = previous != nil && previous != value
            previous = value
            if isChanged { await showTick() }
        }
        .task(id: confirmed) {
            guard let confirmed else { return }
            if confirmed { await showTick() } else { isTickShown = false }
        }
    }

    private func showTick() async {
        isTickShown = true
        AccessibilityNotification.Announcement(GlanceCopy.saved).post()
        try? await Task.sleep(for: .milliseconds(1500))
        if !Task.isCancelled { isTickShown = false }
    }
}
