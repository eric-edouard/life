import AVFAudio
import Accessibility
import FieldDictation
import LifeUI
import SwiftUI

struct DictationKeys: View {
    let dictation: Dictation
    let hasWords: Bool
    let send: (() -> Void)?
    let start: () -> Void
    var isCard = false
    var isDictating: Bool? = nil
    var stop: (() -> Void)?
    /// A chat's sparkle: while it has the slot the microphone never moves. Else Send comes and goes.
    var sparkle: ComposerSparkle?
    /// Live voice on Life's own thread field: holds Send's slot when empty, stands left of mic when Send/Stop takes it.
    var liveVoice: ComposerLiveVoice?
    var act = SendKey.Act.send
    /// The network his message goes on, Send's colour; nil: Life's own.
    var look: ChatLook?
    /// The app a merged chat's Send goes through.
    var network: ComposerNetwork?
    /// Long-press Queue action while the main session is working (default tap steers).
    var onQueue: (() -> Void)?
    /// Optional clear/trash action shown when text is non-empty and not dictating.
    var clear: (() -> Void)?
    /// A search is cleared, not thrown away: ✕ in place of the trash.
    var clearMark = Glyph.Mark.trash
    /// True when attachments are attached (including while uploading) so Send appears immediately and stays put.
    var hasAttachments = false
    /// True when another control (e.g. Translate) sits immediately left of these keys, so the mic never borrows its room.
    var hasLeadingNeighbor = false

    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    /// Single unified animation key for all trailing composer buttons.
    private struct KeysMotionState: Equatable {
        let showsTrailing: Bool
        let showsClear: Bool
        let showsMic: Bool
        let showsVoiceLeft: Bool
        let showsVoiceInSlot: Bool
        let hasStop: Bool
        let showsSparkle: Bool
        let isActiveDictation: Bool
    }

    private var keyTransition: AnyTransition {
        reduceMotion ? .opacity : .scale(scale: 0.78).combined(with: .opacity)
    }

    var body: some View {
        // Keep enough separation between Trash, Mic, and Send/Stop so tapping dictation never hits another action.
        let gap: CGFloat = Metrics.Spacing.s
        if isCard {
            let slot = sparkle != nil ? Metrics.tapTarget : Metrics.Dictation.cardDiscMin
            let isLiveActive = liveVoice?.isActive == true
            // Gate Stop on `!isActiveDictation` too so StopKey never flashes for 1 frame between `.writing -> .rest`
            // and final dictated words landing while AI is answering.
            let hasStop = stop != nil && !isActiveDictation && dictation.phase == .rest && !isLiveActive
            let showsSparkle = sparkle?.isShown == true && !hasStop && !showsSend
            let canOfferVoice =
                liveVoice?.isAvailable == true && !isLiveActive && !isActiveDictation && dictation.phase == .rest
                && sparkle == nil
            let showsVoiceInSlot = canOfferVoice && !hasStop && !showsSend
            let showsVoiceLeft = canOfferVoice && (hasStop || showsSend)
            let showsMic = !isLiveActive
            let showsTrailing = hasStop || sparkle?.holdsSlot == true || (send != nil && showsSend) || showsVoiceInSlot
            let showsClear = clear != nil && !isActiveDictation && dictation.phase == .rest && !isLiveActive
            // Plain HStack (no nested GlassEffectContainer inside ComposerGlass's clipped .barGlass): keeps each
            // button's native Liquid Glass circle rock-solid without ghosting/disappearing when composer height changes.
            HStack(spacing: gap) {
                if showsClear, let clear {
                    ClearKey(clear: clear, mark: clearMark)
                        .frame(width: slot, height: Metrics.tapTarget)
                        .transition(keyTransition)
                }
                if showsVoiceLeft, let startVoice = liveVoice?.start {
                    LiveVoiceKey(start: startVoice, width: slot)
                        .frame(width: slot, height: Metrics.tapTarget)
                        .transition(keyTransition)
                }
                if showsMic {
                    DictationMic(
                        dictation: dictation, canSend: send != nil, start: start, isCard: true,
                        leadingHitInset: (!showsClear && !showsVoiceLeft && !hasLeadingNeighbor)
                            ? Metrics.Spacing.s : 0
                    )
                    .frame(width: slot, height: Metrics.tapTarget)
                    .transition(keyTransition)
                }
                if showsTrailing {
                    ZStack {
                        if hasStop, let stop {
                            StopKey(stop: stop, isCard: true)
                                .transition(keyTransition)
                        } else if showsSparkle, let sparkle {
                            SparkleKey(sparkle: sparkle)
                                .transition(keyTransition)
                        } else if let send {
                            // Off while a run's words are written: they land first.
                            SendKey(
                                dictation: dictation,
                                isLit: isRunning || (hasWords && dictation.phase == .rest),
                                send: send, isCard: true, act: act, look: look, width: slot, network: network,
                                onQueue: onQueue,
                                voiceStart: canOfferVoice ? liveVoice?.start : nil,
                                showsVoiceInSlot: showsVoiceInSlot
                            )
                            .transition(keyTransition)
                        }
                    }
                    .frame(width: slot, height: Metrics.tapTarget)
                    .transition(keyTransition)
                }
            }
            .motion(
                Motion.keyboardRoom,
                value: KeysMotionState(
                    showsTrailing: showsTrailing,
                    showsClear: showsClear,
                    showsMic: showsMic,
                    showsVoiceLeft: showsVoiceLeft,
                    showsVoiceInSlot: showsVoiceInSlot,
                    hasStop: hasStop,
                    showsSparkle: showsSparkle,
                    isActiveDictation: isActiveDictation
                )
            )
        } else {
            HStack(spacing: gap) {
                DictationMic(
                    dictation: dictation, canSend: send != nil, start: start, isCard: false,
                    leadingHitInset: hasLeadingNeighbor ? 0 : Metrics.Spacing.s
                )
                if let stop, dictation.phase == .rest {
                    StopKey(stop: stop, isCard: false)
                } else if let send {
                    SendKey(
                        dictation: dictation,
                        isLit: isRunning || (hasWords && dictation.phase == .rest),
                        send: send, isCard: false
                    )
                }
            }
        }
    }

    private var isActiveDictation: Bool {
        isDictating ?? (dictation.phase != .rest)
    }

    private var showsSend: Bool {
        hasWords || hasAttachments || isActiveDictation || dictation.isSending
    }
    private var isRunning: Bool { dictation.phase == .starting || dictation.phase == .listening }
}

extension View {
    /// One of two keys sharing a slot. Only its opacity animates here: where it stands moves with the field.
    func crossFades(isShown: Bool) -> some View {
        allowsHitTesting(isShown)
            .accessibilityHidden(!isShown)
            .animation(Motion.standard) { $0.opacity(isShown ? 1 : 0) }
    }
}

/// Clears the composer's current text in one tap, matching Mic and Send's Liquid Glass circle and spacing.
private struct ClearKey: View {
    let clear: () -> Void
    let mark: Glyph.Mark

    var body: some View {
        Button(action: clear) {
            Glyph(mark, size: 17)
                .foregroundStyle(Palette.muted)
                .frame(width: Metrics.ratingMark, height: Metrics.ratingMark)
                .glassEffect(Glass.bar.interactive(), in: .circle)
                .frame(width: Metrics.Dictation.cardDiscMin, height: Metrics.tapTarget)
                .contentShape(.rect)
        }
        .buttonStyle(.plain)
        .accessibilityLabel("Clear text")
    }
}

/// Stop, while Life works: one solid `fg` disc with a square in it, in the place of the keys.
private struct StopKey: View {
    let stop: () -> Void
    var isCard = false

    var body: some View {
        Button(action: stop) {
            Glyph(.stop, size: 14).foregroundStyle(Palette.on).frame(
                width: Metrics.ratingMark, height: Metrics.ratingMark
            )
            .glassEffect(Glass.regular.tint(Palette.fg).interactive(), in: .circle)
            .frame(width: isCard ? Metrics.Dictation.cardDiscMin : Metrics.tapTarget, height: Metrics.tapTarget)
            .contentShape(.rect)
        }
        .buttonStyle(.plain).accessibilityLabel(GlanceCopy.stop)
    }
}
