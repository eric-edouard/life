import SwiftUI

/// The field at the bottom of every screen: type, or hold the microphone to talk, then send. While Life answers and
/// the field is empty, its keys are one Stop. It grows upward with his words (`DictationField`'s card).
/// Armed with "Tell Life" on an open item (`docs/design/2026-11-30-tell-life-about-this-v2.html`, join B), one rounded
/// block holds a bar naming the item, with its cancel, over the field as a well.
struct AskField: View {
    @Binding var text: String
    let isWorking: Bool
    @Binding var isSpeaking: Bool
    var isFocused: FocusState<Bool>.Binding
    /// The item he is telling Life about: the bar names it and the field's placeholder says so.
    var telling: LifeStore.Telling?
    let send: () -> Void
    let stop: () -> Void
    let cancelTelling: () -> Void

    var body: some View {
        VStack(spacing: 0) {
            if let telling { bar(telling) }
            DictationField(
                prompt: telling.map { "Tell Life about \($0.title)…" } ?? "Ask Life or hold to talk", text: $text,
                axis: .vertical, focused: isFocused, send: send, isCard: true, listening: $isSpeaking,
                stop: isWorking && text.isEmpty ? stop : nil
            )
            .font(.ownerMessage).foregroundStyle(Palette.fg)
            .padding(.leading, telling == nil ? Metrics.gutter : Metrics.Spacing.l)
            .padding(.trailing, Metrics.Spacing.xs)
            .background(telling == nil ? .clear : Palette.tint, in: .rect(cornerRadius: Metrics.Radius.sheet))
            .padding(.horizontal, telling == nil ? 0 : Metrics.Spacing.xs)
            .padding(.bottom, telling == nil ? 0 : Metrics.Spacing.xs)
        }
        .glassEffect(.regular.interactive(), in: .rect(cornerRadius: Metrics.Radius.pill))
        .motion(Motion.standard, value: telling)
    }

    private func bar(_ telling: LifeStore.Telling) -> some View {
        HStack(spacing: Metrics.Spacing.m) {
            ItemDisc(face: .initial(String(telling.title.prefix(1))))
            VStack(alignment: .leading, spacing: 0) {
                Text("Telling Life about").font(.metaStrong).foregroundStyle(Palette.muted)
                Text(telling.title).font(.bodyStrong).lineLimit(1)
            }
            Spacer(minLength: 0)
            Button(action: cancelTelling) {
                Glyph(.close, size: 16).foregroundStyle(Palette.fg).frame(
                    width: Metrics.cancelDisc, height: Metrics.cancelDisc
                )
                .background(Palette.tint, in: .circle)
            }
            .buttonStyle(.plain).accessibilityLabel("Cancel").accessibilityIdentifier(AID.tellCancel)
        }
        .padding(.leading, Metrics.Spacing.m).padding(.trailing, Metrics.Spacing.s).padding(
            .vertical, Metrics.Spacing.s
        )
        .accessibilityElement(children: .contain).accessibilityIdentifier(AID.tellBar)
    }
}
