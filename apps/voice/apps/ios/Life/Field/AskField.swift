import SwiftUI

extension EnvironmentValues {
    /// Puts words in the persistent `AskField` and focuses it: his question to edit and send again, or the words he
    /// selected to ask about (set by `RootView`).
    @Entry var fillAsk: FillAsk?
}

struct FillAsk {
    let fill: @MainActor (String) -> Void
    @MainActor func callAsFunction(_ words: String) { fill(words) }
}

/// The one persistent field at the bottom of the app (chat, Ask, Matter, Profile): type, or hold the microphone to
/// talk, then send. Adapts its placeholder to the open overlay, or joins a bar above the field when hand-editing a
/// draft or armed with Tell Life. While Life answers and the field is empty, its keys are one Stop.
struct AskField: View {
    @Binding var text: String
    let isWorking: Bool
    @Binding var isSpeaking: Bool
    var isFocused: FocusState<Bool>.Binding
    /// Context-aware placeholder when an Ask, Matter, or Profile overlay is open.
    var contextPrompt: String?
    /// Active hand-edit of a draft in the same persistent field.
    var draftEdit: LifeStore.DraftEdit?
    /// The item he is telling Life about: the bar names it and the field's placeholder says so.
    var telling: LifeStore.Telling?
    let send: () -> Void
    let stop: () -> Void
    let cancelTelling: () -> Void
    var cancelDraftEdit: () -> Void = {}

    private var hasBar: Bool { draftEdit != nil || telling != nil }

    private var prompt: String {
        if draftEdit != nil { return "Your message" }
        if let telling { return "Tell Life about \(telling.title)…" }
        return contextPrompt ?? "Ask Life or hold to talk"
    }

    var body: some View {
        VStack(spacing: 0) {
            if let draftEdit {
                editBar(draftEdit)
            } else if let telling {
                bar(telling)
            }
            DictationField(
                prompt: prompt, text: $text,
                axis: .vertical, focused: isFocused, send: send, isCard: true, listening: $isSpeaking,
                stop: draftEdit == nil && isWorking && text.isEmpty ? stop : nil
            )
            .identified(draftEdit.map { AID.askHandEdit($0.ref) })
            .font(.ownerMessage).foregroundStyle(Palette.fg)
            .padding(.leading, hasBar ? Metrics.Spacing.l : Metrics.gutter)
            .padding(.trailing, Metrics.Spacing.xs)
            .background(hasBar ? Palette.tint : .clear, in: .rect(cornerRadius: Metrics.Radius.sheet))
            .padding(.horizontal, hasBar ? Metrics.Spacing.xs : 0)
            .padding(.bottom, hasBar ? Metrics.Spacing.xs : 0)
        }
        .glassEffect(.regular.interactive(), in: .rect(cornerRadius: Metrics.Radius.pill))
        .motion(Motion.standard, value: telling)
        .motion(Motion.standard, value: draftEdit)
    }

    private func editBar(_ edit: LifeStore.DraftEdit) -> some View {
        HStack(spacing: Metrics.Spacing.m) {
            VStack(alignment: .leading, spacing: 0) {
                Text("Editing draft").font(.metaStrong).foregroundStyle(Palette.muted)
                Text(edit.title).font(.bodyStrong).lineLimit(1)
            }
            Spacer(minLength: 0)
            Button(action: cancelDraftEdit) {
                Glyph(.close, size: 16).foregroundStyle(Palette.fg).frame(
                    width: Metrics.cancelDisc, height: Metrics.cancelDisc
                )
                .background(Palette.tint, in: .circle)
            }
            .buttonStyle(.plain).accessibilityLabel("Cancel edit")
        }
        .padding(.leading, Metrics.Spacing.l).padding(.trailing, Metrics.Spacing.s).padding(
            .vertical, Metrics.Spacing.s
        )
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
