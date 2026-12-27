import AVFAudio
import Accessibility
import FieldDictation
import LifeUI
import LifeWire
import SwiftUI

struct SendKey: View {
    /// What his words do: they go; he reads their translation over first; they are saved to a draft, nothing goes; or
    /// Life changes the draft on them.
    enum Act {
        case send, review, save, askLife
        var glyph: Glyph.Mark {
            switch self {
            case .send: .send
            case .review: .translate
            case .save: .tick
            case .askLife: .sparkle
            }
        }
        var label: String {
            switch self {
            case .send: GlanceCopy.send
            case .review: "See the translation"
            case .save: GlanceCopy.done
            case .askLife: GlanceCopy.askLife
            }
        }
    }

    let dictation: Dictation
    let isLit: Bool
    let send: () -> Void
    var isCard = false
    var act = Act.send
    /// Its tap area's width when the slot sets it (a chat's); nil: its look's own.
    var width: CGFloat?
    /// The app it sends through where he has a choice: its mark on the key, a long press opens the others.
    var network: ComposerNetwork?
    /// Optional long-press Queue action while the main session is working (default tap steers).
    var onQueue: (() -> Void)?

    var body: some View {
        Group {
            if let network {
                Menu {
                    ComposerNetworkPicker(network: network)
                } label: {
                    face
                } primaryAction: {
                    if isLit { press() }
                }
                // Open even while this app can't send: another one may.
                .disabled(dictation.isSending || dictation.phase == .writing)
                .menuStyle(.button)
                .menuOrder(.fixed)
                .accessibilityHint(isLit ? "" : "Not ready to send")
                .accessibilityValue("With \(NetworkName.name(network.into.source))")
                .accessibilityActions {
                    ForEach(network.chats.filter { $0 != network.into }, id: \.self) { chat in
                        Button("Use \(NetworkName.name(chat.source))") { network.pick(chat) }
                    }
                }
                // Over the menu, never in its label: the key's glass would cut the mark to its circle.
                .wearsNetwork(network.into.source)
            } else if let onQueue {
                Menu {
                    Button {
                        if isLit { press() }
                    } label: {
                        Label {
                            Text("Steer")
                        } icon: {
                            Glyph.image(.send)
                        }
                    }
                    Button {
                        if isLit { onQueue() }
                    } label: {
                        Label {
                            Text("Queue")
                        } icon: {
                            Glyph.image(.clock)
                        }
                    }
                } label: {
                    face.contentShape(.rect)
                } primaryAction: {
                    if isLit { press() }
                }
                .disabled(!isLit || dictation.isSending)
                .menuStyle(.button)
                .menuOrder(.fixed)
                .accessibilityHint("Tap to steer, hold to queue")
            } else {
                Button(action: press) { face }.disabled(!isLit || dictation.isSending)
            }
        }
        .buttonStyle(.plain)
        .accessibilityLabel(act.label)
    }

    private func press() {
        if dictation.phase == .rest { send() } else { dictation.send() }
    }

    private var face: some View {
        Group {
            if dictation.isSending {
                Spinner(size: .regular, track: Palette.on.opacity(0.2)).foregroundStyle(Palette.on)
            } else {
                Glyph(act.glyph, size: 20)
                    .foregroundStyle(isOn ? Palette.on : Palette.muted.opacity(isCard ? 0.45 : 1))
            }
        }
        .frame(width: Metrics.ratingMark, height: Metrics.ratingMark)
        .glassEffect(
            isOn ? Glass.regular.tint(Palette.fg).interactive() : Glass.bar.interactive(),
            in: .circle
        )
        .scaleEffect(isCard && !isOn ? 0.96 : 1)
        .motion(Motion.standard, value: isOn)
        .motion(Motion.standard, value: dictation.isSending)
        .frame(
            width: width ?? (isCard ? Metrics.Dictation.cardDiscMin : Metrics.tapTarget), height: Metrics.tapTarget
        )
        .contentShape(.rect)
    }

    private var isOn: Bool { isLit || dictation.isSending }
}
