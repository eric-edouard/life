import LifeAppCore
import LifeAppWire
import SwiftUI

/// Teaching Life his voice through his pendant: the sentence he reads, the clip he plays and answers for, and why when
/// it can't be used. Its words are the setup catalog's, which Windows' page draws too.
struct VoiceStep: View {
    let setup: Setup

    private var voice: SetupVoice { setup.voice }

    var body: some View {
        if let words = setup.catalog?.teachVoice {
            switch voice.screen {
            case .listen: listen(words)
            case .confirm: confirm(words)
            case .known: known(words)
            }
        }
    }

    private func listen(_ words: TeachVoiceWords) -> some View {
        let notice = voice.notice.flatMap { words.notices[$0.id] }
        let lead = notice?.lead.replacingOccurrences(of: "{line}", with: voice.notice?.line ?? "")
        let needsTranscription = voice.notice?.id == "not_set_up" && notice?.button != nil
        return SetupPage(
            setup: setup,
            answer: needsTranscription ? nil : notice?.button,
            act: { setup.openTranscriptionFromVoice() }
        ) {
            Part(at: 0) { Question(notice?.title ?? words.listen.title) }
            Part(at: 1) { Lead(lead ?? words.listen.lead) }
            if needsTranscription, let button = notice?.button {
                Part(at: 2) {
                    Tile {
                        HStack(alignment: .center, spacing: Brand.Spacing.content) {
                            Image(systemName: "mic.fill")
                                .font(Brand.system(size: Brand.TextSize.body, weight: .semibold))
                                .foregroundStyle(Brand.fg)
                                .frame(width: Brand.Size.integrationIcon, height: Brand.Size.integrationIcon)
                                .background(Brand.tint, in: Circle())
                                .accessibilityHidden(true)
                            VStack(alignment: .leading, spacing: Brand.Spacing.xs) {
                                Text("Transcription").font(Brand.sans(Brand.TextSize.title, Brand.Weight.bold))
                                Text("Choose where to process recordings.")
                                    .font(Brand.sans(Brand.TextSize.line))
                                    .foregroundStyle(Brand.muted)
                            }
                            Spacer(minLength: Brand.Size.minimumGap)
                            Button(button) { setup.openTranscriptionFromVoice() }
                                .buttonStyle(CreamButton())
                        }
                    }
                }
                Part(at: 3) { hint("You’ll come back here to teach Life your voice.") }
            } else if notice?.isListening != false {
                Part(at: 2) {
                    Tile {
                        if notice == nil { hint(words.listen.hint) }
                        Text("“\(words.sentence)”")
                            .font(Brand.sans(Brand.FontSize.title, Brand.Weight.semibold))
                            .lineSpacing(Brand.Spacing.compact)
                            .fixedSize(horizontal: false, vertical: true)
                    }
                }
                Part(at: 3) {
                    HStack(spacing: Brand.Spacing.row) {
                        Spinner()
                        Text(notice == nil ? words.listen.waiting : words.listen.again)
                        Text(voice.waitingSince, style: .timer).monospacedDigit()
                    }
                    .font(Brand.sans(Brand.FontSize.largeBody))
                    .foregroundStyle(Brand.muted)
                }
            }
            if notice == nil { Part(at: 4) { hint(onThisMac(words.listen.wait)) } }
        }
    }

    private func confirm(_ words: TeachVoiceWords) -> some View {
        SetupPage(
            setup: setup, answer: voice.isSaving ? "Saving…" : words.confirm.yes,
            isAnswerOn: voice.isPlayed && !voice.isSaving,
            act: { Task { await voice.confirm() } }
        ) {
            Part(at: 0) { Question(words.confirm.title) }
            Part(at: 1) { Lead(words.confirm.lead) }
            Part(at: 2) {
                Tile {
                    HStack(spacing: Brand.Spacing.content) {
                        Button {
                            voice.play()
                        } label: {
                            Image(systemName: "play.fill")
                                .font(Brand.system(size: Brand.TextSize.body))
                                .foregroundStyle(Brand.on)
                                .frame(width: Brand.Size.tapTarget, height: Brand.Size.tapTarget)
                                .background(Brand.fg, in: Circle())
                        }
                        .buttonStyle(.plain)
                        .accessibilityLabel(words.confirm.play)
                        Sentence("“\(voice.turn?.text ?? "")”")
                    }
                    hint(words.confirm.heard)
                }
            }
            if voice.saveFailed {
                Part(at: 3) {
                    Text(words.notSaved).font(Brand.sans(Brand.TextSize.line)).foregroundStyle(Brand.flag)
                }
            }
        }
    }

    private func known(_ words: TeachVoiceWords) -> some View {
        SetupPage(setup: setup, answer: words.known.answer, act: { setup.leaveVoice() }) {
            Part(at: 0) { Question(words.known.title) }
            Part(at: 1) { Lead(words.known.lead) }
            Part(at: 2) {
                Tile {
                    HStack(spacing: Brand.Spacing.m) {
                        Text(words.known.label).foregroundStyle(Brand.muted)
                        Spacer(minLength: Brand.Size.labelGap)
                        Text(onThisMac(words.known.value))
                            .font(Brand.sans(Brand.FontSize.largeBody, Brand.Weight.semibold))
                            .foregroundStyle(Brand.ok)
                    }
                    .font(Brand.sans(Brand.FontSize.largeBody))
                }
            }
        }
    }

    private func hint(_ words: String) -> some View {
        Text(words).font(Brand.sans(Brand.TextSize.heading)).foregroundStyle(Brand.muted)
    }

    private func onThisMac(_ words: String) -> String {
        words.replacingOccurrences(of: "{computer}", with: "Mac")
    }
}
