import LifeUI
import SwiftUI

/// A search field under a tab's title in the bars' clear glass (`Glass.bar`): the system's own (`searchable`) is frosted,
/// with no way to change it (owner, 17 Dec 2026). Its ✕ shows while he searches: it clears the words and puts the
/// keyboard away.
internal struct BarSearchField: View {
    internal let prompt: String
    @Binding internal var words: String
    @FocusState private var isFocused: Bool

    private var isSearching: Bool { isFocused || !words.isEmpty }

    internal var body: some View {
        HStack(spacing: Metrics.Spacing.s) {
            Glyph(.search).foregroundStyle(Palette.fg).accessibilityHidden(true)
            TextField(prompt, text: $words, prompt: Text(prompt).foregroundStyle(Palette.muted))
                .font(.ownerMessage).foregroundStyle(Palette.fg)
                .focused($isFocused)
                .submitLabel(.search)
                .autocorrectionDisabled()
                .accessibilityAddTraits(.isSearchField)
            if isSearching {
                Button {
                    words = ""
                    isFocused = false
                    // On iOS 26 the focus state alone leaves the keyboard up.
                    UIApplication.shared.sendAction(
                        #selector(UIResponder.resignFirstResponder), to: nil, from: nil, for: nil)
                } label: {
                    Glyph(.close).foregroundStyle(Palette.muted)
                        .frame(width: Metrics.tapTarget, height: Metrics.tapTarget)
                        .contentShape(.circle)
                }
                .buttonStyle(.plain)
                .accessibilityLabel("Clear search")
                .appears(.opacity)
            }
        }
        .padding(.leading, Metrics.Spacing.m)
        .padding(.trailing, isSearching ? Metrics.Spacing.zero : Metrics.Spacing.m)
        .frame(minHeight: Metrics.tapTarget)
        .contentShape(.rect(cornerRadius: Metrics.Radius.pill))
        .onTapGesture { isFocused = true }
        .barGlass(in: .rect(cornerRadius: Metrics.Radius.pill))
        .motion(Motion.standard, value: isSearching)
    }
}
