import LifeUI
import SwiftUI

/// A chat in a language he doesn't write: whether what he sends is translated into it.
struct ComposerTranslation {
    /// The chat's language, as he reads it ("Thai").
    let language: String
    @Binding var isOn: Bool
}

/// Its switch in the field, beside the microphone: always in the same place, whatever he writes (the owner, 23 Dec 2026).
struct TranslateKey: View {
    let translation: ComposerTranslation

    var body: some View {
        Button {
            translation.isOn.toggle()
        } label: {
            Glyph(.translate, size: Metrics.pie)
                .foregroundStyle(translation.isOn ? Palette.fg : Palette.muted.opacity(Metrics.Opacity.dim))
                .frame(width: Metrics.chip, height: Metrics.chip)
                .background { Circle().fill(Palette.fg.opacity(translation.isOn ? Metrics.Opacity.wash : 0)) }
                .frame(width: Metrics.tapTarget, height: Metrics.tapTarget)
                .contentShape(.rect)
        }
        .buttonStyle(.plain)
        .motion(Motion.standard, value: translation.isOn)
        .haptic(.selection, trigger: translation.isOn)
        .accessibilityLabel("Translate to \(translation.language)")
        .accessibilityAddTraits(.isToggle)
        .accessibilityValue(translation.isOn ? "On" : "Off")
    }
}
