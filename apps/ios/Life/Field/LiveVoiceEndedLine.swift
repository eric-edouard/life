import LifeNavigation
import LifeReadState
import LifeTransport
import LifeUI
import LifeWire
import SwiftUI

/// Problem card line shown once inside `ComposerErrorCard` when live voice ends with an owner-facing message,
/// beside the one step that settles it when it is known. The step only opens a page: the line stays until it is settled or
/// he dismisses it, so coming back moves nothing.
struct LiveVoiceEndedLine: View {
    let message: String
    var step: LiveVoiceSession.Step?
    let dismiss: () -> Void

    @Environment(ReadStore<SettingsView>.self) private var settings: ReadStore<SettingsView>?
    @Environment(OutsideThreadDoor.self) private var door: OutsideThreadDoor?
    @Environment(\.dynamicTypeSize) private var dynamicTypeSize

    var body: some View {
        // The largest words need the whole width: the step goes under them.
        let words =
            dynamicTypeSize.isAccessibilitySize
            ? AnyLayout(VStackLayout(alignment: .leading, spacing: Metrics.Spacing.s))
            : AnyLayout(HStackLayout(spacing: Metrics.Spacing.s))
        HStack(spacing: Metrics.Spacing.s) {
            words {
                Text(message)
                    .font(.threadCaption)
                    .foregroundStyle(Palette.fg)
                    .fixedSize(horizontal: false, vertical: true)
                    .frame(maxWidth: .infinity, alignment: .leading)
                if let step, let door {
                    QuietChip(title(of: step)) { open(step, through: door) }.fixedSize()
                }
            }
            Button(action: dismiss) {
                Glyph(.close, size: 12)
                    .foregroundStyle(Palette.muted)
                    .frame(width: Metrics.Spacing.xl, height: Metrics.Spacing.xl)
                    .background(Palette.fg.opacity(Metrics.Opacity.well), in: .circle)
            }
            .buttonStyle(.plain)
            .accessibilityLabel("Dismiss")
        }
    }

    private func title(of step: LiveVoiceSession.Step) -> String {
        switch step {
        case .pair: GlanceCopy.pairAgain
        case .setup(let setup):
            switch setup.need {
            case .off: "Set up"
            case .missingKey: "Add key"
            case .refusedKey: "Change key"
            case .unpaired: GlanceCopy.pairAgain
            }
        }
    }

    private func open(_ step: LiveVoiceSession.Step, through door: OutsideThreadDoor) {
        switch step {
        case .pair: door.openSettings(.phone(.pair), zoom: .system)
        case .setup(let setup):
            if let provider = setup.key(in: settings?.value?.liveVoice ?? []) {
                door.open(.pendant(.detail(.liveVoiceKey(provider))), zoom: .system)
            } else {
                door.openSettings(.liveVoice, zoom: .system)
            }
        }
    }
}
