import LifeWire
import LifeUI
import SwiftUI
import UIKit

/// A long-pressed message's reaction bar (§10.5): one Liquid Glass capsule of the chat's quick emoji
/// (`ChatTakes.Reactions.quick`), his current one on a lit disc, where a tap takes it back, and "+" for every emoji
/// where the chat takes any. The emoji pop in one after another with `Motion.react`; a pick taps a light haptic. It
/// draws and calls back: the chat page asks the reaction card or the unreact act.
struct ReactionBar: View {
    let quick: QuickReactions
    /// His reaction on this message, if any.
    var mine: String?
    let pick: (String) -> Void
    let unreact: () -> Void
    /// "+": every emoji (the system's picker).
    var more: () -> Void = {}

    @State private var isIn = false
    @State private var picked = 0
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    var body: some View {
        HStack(spacing: Metrics.Spacing.zero) {
            ForEach(Array(quick.keys.enumerated()), id: \.element) { index, key in
                Button {
                    picked += 1
                    if key == mine { unreact() } else { pick(key) }
                } label: {
                    // The system font: an emoji in the brand's line box measures as clipped.
                    Text(key).font(.title2)
                        .frame(width: Metrics.tapTarget, height: Metrics.tapTarget)
                        .background(key == mine ? Palette.glass : .clear, in: .circle)
                        .contentShape(.circle)
                }
                .buttonStyle(.plain)
                .popsIn(isIn, order: index, reduceMotion: reduceMotion)
                .accessibilityLabel(
                    key == mine ? QuickReactions.removeLabel(for: key) : QuickReactions.reactLabel(for: key))
            }
            if quick.hasMore {
                Button {
                    more()
                } label: {
                    Glyph(.plus, size: 18).foregroundStyle(Palette.fg)
                        .frame(width: Metrics.tapTarget, height: Metrics.tapTarget)
                        .background(Palette.tint, in: .circle)
                        .contentShape(.circle)
                }
                .buttonStyle(.plain)
                .popsIn(isIn, order: quick.keys.count, reduceMotion: reduceMotion)
                .accessibilityLabel(QuickReactions.moreLabel)
            }
        }
        .padding(Metrics.Spacing.xs)
        .glassEffect(.regular, in: .capsule)
        .haptic(.impact(weight: .light), trigger: picked)
        .onAppear { isIn = true }
        .accessibilityElement(children: .contain)
        .accessibilityLabel(QuickReactions.reactionsLabel)
    }
}

extension View {
    /// One emoji of the bar landing: from a third of its size, 25 ms after the one before; at once under Reduce Motion.
    fileprivate func popsIn(_ isIn: Bool, order: Int, reduceMotion: Bool) -> some View {
        scaleEffect(isIn || reduceMotion ? 1 : 0.3).opacity(isIn ? 1 : 0)
            .animation(reduceMotion ? nil : Motion.react.delay(Double(order) * 0.025), value: isIn)
    }
}

/// "+" on the reaction bar: the phone's emoji keyboard, raised at once over the page; the first emoji typed is his pick,
/// and the keyboard going down ends it. Draws nothing.
struct EmojiKeyboard: UIViewRepresentable {
    let picked: (String) -> Void
    let ended: () -> Void

    func makeUIView(context: Context) -> EmojiField {
        let field = EmojiField()
        field.picked = picked
        field.ended = ended
        Task { @MainActor in field.becomeFirstResponder() }
        return field
    }

    func updateUIView(_ field: EmojiField, context: Context) {}

    final class EmojiField: UITextField, UITextFieldDelegate {
        var picked: (String) -> Void = { _ in }
        var ended: () -> Void = {}

        override init(frame: CGRect) {
            super.init(frame: frame)
            delegate = self
            tintColor = .clear
        }

        required init?(coder: NSCoder) { nil }

        /// The emoji keyboard, where the phone has it.
        override var textInputMode: UITextInputMode? {
            UITextInputMode.activeInputModes.first { $0.primaryLanguage == "emoji" } ?? super.textInputMode
        }

        func textField(_ field: UITextField, shouldChangeCharactersIn range: NSRange, replacementString text: String)
            -> Bool
        {
            if let emoji = text.first,
                emoji.unicodeScalars.first?.properties.isEmojiPresentation == true
                    || emoji.unicodeScalars.count > 1
            {
                picked(String(emoji))
                resignFirstResponder()
            }
            return false
        }

        func textFieldDidEndEditing(_ field: UITextField) { ended() }
    }
}
