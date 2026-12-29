import LifeUI
import SwiftUI

/// A one-line field with the microphone (`DictationField`): 48 high capsule, no outline, its fill by the surface it
/// sits on.
struct Field: View {
    let prompt: String
    @Binding var text: String
    var surface = Surface.page
    /// A symbol leading the text, as a search field has.
    var icon: String?
    /// Its one submit, when it has one: the field's Send (`DictationField.send`).
    var send: (() -> Void)?
    /// Stable recovery key forwarded to `DictationField`.
    var recoveryTarget: String? = nil

    var body: some View {
        HStack(spacing: Metrics.Spacing.m) {
            if let icon { Image(systemName: icon).foregroundStyle(Palette.muted).accessibilityHidden(true) }
            DictationField(prompt: prompt, text: $text, send: send, recoveryTarget: recoveryTarget)
                .font(.body15).foregroundStyle(Palette.fg)
        }
        .padding(.horizontal, Metrics.gutter)
        .frame(minHeight: Metrics.askDisc)
        .pillFill(surface.fill)
    }
}
