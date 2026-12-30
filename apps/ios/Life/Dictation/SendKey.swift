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
    /// The network his message goes on: the disc in its colour; nil: Life's own.
    var look: ChatLook?
    /// Its tap area's width when the slot sets it (a chat's); nil: its look's own.
    var width: CGFloat?
    /// The app it sends through where he has a choice: its mark on the key, a long press opens the others.
    var network: ComposerNetwork?
    /// Optional long-press Queue action while the main session is working (default tap steers).
    var onQueue: (() -> Void)?
    /// When non-nil, live voice shares this slot's single persistent cream disc and crosses glyphs with Send.
    var voiceStart: (() -> Void)?
    /// True when the wave glyph is currently shown in the shared slot instead of Send.
    var showsVoiceInSlot = false

    @Environment(\.accessibilityReduceMotion) private var reduceMotion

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
            } else if let onQueue, !showsVoiceInSlot {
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
                Button(action: primaryTap) { face }.disabled(!showsVoiceInSlot && (!isLit || dictation.isSending))
            }
        }
        .buttonStyle(.plain)
        .accessibilityLabel(showsVoiceInSlot ? "Talk with Life" : act.label)
    }

    private func primaryTap() {
        if showsVoiceInSlot, let voiceStart {
            Haptics.play(.light)
            voiceStart()
        } else {
            press()
        }
    }

    private func press() {
        if dictation.phase == .rest { send() } else { dictation.send() }
    }

    private var face: some View {
        ZStack {
            if dictation.isSending {
                Spinner(size: .regular, track: ink.opacity(0.2)).foregroundStyle(ink)
            } else {
                Glyph(act.glyph, size: 20)
                    .foregroundStyle(isOn ? ink : Palette.muted.opacity(isCard ? 0.45 : 1))
                    .scaleEffect(reduceMotion ? 1 : (showsVoiceInSlot ? 0.6 : 1))
                    .crossFades(isShown: !showsVoiceInSlot)
                if voiceStart != nil {
                    Glyph(.wave, size: 20)
                        .foregroundStyle(Palette.on)
                        .scaleEffect(reduceMotion ? 1 : (showsVoiceInSlot ? 1 : 0.6))
                        .crossFades(isShown: showsVoiceInSlot)
                }
            }
        }
        .frame(width: Metrics.ratingMark, height: Metrics.ratingMark)
        .glassEffect(
            isOn ? Glass.regular.tint(look?.sentTint ?? Palette.fg).interactive() : Glass.bar.interactive(),
            in: .circle
        )
        .scaleEffect(isCard && !isOn ? 0.96 : 1)
        .motion(Motion.standard, value: isOn)
        .motion(Motion.standard, value: dictation.isSending)
        .motion(Motion.keyboardRoom, value: showsVoiceInSlot)
        .frame(
            width: width ?? (isCard ? Metrics.Dictation.cardDiscMin : Metrics.tapTarget), height: Metrics.tapTarget
        )
        .contentShape(.rect)
    }

    private var ink: Color { look?.text ?? Palette.on }
    private var isOn: Bool { showsVoiceInSlot || isLit || dictation.isSending }
}
