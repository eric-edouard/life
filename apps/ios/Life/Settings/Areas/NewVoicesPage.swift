import LifeNavigation
import LifeReadState
import LifeUI
import LifeWire
import ServerAPI
import SwiftUI

struct NewVoicesPage: View {
    @Environment(ReadStore<SettingsView>.self) private var settings
    @Environment(SyncStore.self) private var sync
    @Environment(LifeSettingsActions.self) private var actions
    @Environment(\.scenePhase) private var phase
    @State private var waiting: [NewVoice]?
    @State private var failed = false
    @State private var attempt = 0

    var body: some View {
        let choice = settings.value?.recordingPrivacy
        SettingsPageScaffold(title: "New voices") {
            if phase != .active {
                EmptyView()
            } else if let waiting, choice?.myConversations == true {
                NewVoicesList(voices: waiting) { id in self.waiting?.removeAll { $0.id == id } }
            } else if failed || choice == nil {
                Button("Try again", action: tryAgain).buttonStyle(.pill(.quiet))
            } else if choice?.myConversations == false {
                SettingsNoteLine(text: "None waiting")
            } else {
                PageLoading()
            }
        }
        .task(id: phase == .active && choice?.myConversations == true ? attempt : nil) {
            guard phase == .active, choice?.myConversations == true else { waiting = nil; return }
            failed = false
            let rows = try? await sync.client?.newVoices(for: choice)
            guard !Task.isCancelled else { return }
            waiting = rows
            failed = rows == nil
        }
    }

    private func tryAgain() {
        Task {
            await actions.refreshSettings()
            attempt += 1
        }
    }
}

struct NewVoicesList: View {
    let voices: [NewVoice]
    @State var opened: UUID?
    var sample: NewVoice.Clip?
    let remove: (UUID) -> Void

    var body: some View {
        VStack(alignment: .leading, spacing: Metrics.Spacing.l) {
            if voices.isEmpty {
                Text("None waiting. Voices from conversations without you show here for 24 hours.")
                    .font(.body15).foregroundStyle(Palette.muted)
            }
            ForEach(voices) { voice in
                VStack(alignment: .leading, spacing: Metrics.Spacing.s) {
                    Button {
                        opened = opened == voice.id ? nil : voice.id
                    } label: {
                        VStack(alignment: .leading, spacing: Metrics.Spacing.xs) {
                            Text(when(voice.startedAt)).font(.rowTitle).foregroundStyle(Palette.fg)
                            if voice.isUnheard {
                                Text("Life couldn’t check these voices yet.").font(.line).foregroundStyle(Palette.flag)
                            }
                            Text(deletion(voice.deletedAt)).font(.line).foregroundStyle(Palette.muted)
                        }
                        .frame(maxWidth: .infinity, minHeight: Metrics.tapTarget, alignment: .leading)
                        .contentShape(.rect)
                    }
                    .buttonStyle(.plain)
                    if opened == voice.id {
                        VoiceReview(id: voice.id, clip: sample) { remove(voice.id) }
                    }
                }
                .settingsCard("New voices", id: "newVoices.row")
            }
        }
        .motion(Motion.standard, value: opened)
        .onDisappear { opened = nil }
    }

    private func time(_ date: Date) -> String {
        date.formatted(
            .dateTime.hour(.twoDigits(amPM: .omitted)).minute(.twoDigits).locale(Locale(identifier: "en_GB")))
    }

    private func when(_ date: Date) -> String {
        let day =
            Calendar.current.isDateInToday(date)
            ? "Today" : Calendar.current.isDateInYesterday(date) ? "Yesterday" : date.formatted(.dateTime.month().day())
        return "\(day) \(time(date))"
    }

    private func deletion(_ date: Date) -> String {
        let day =
            Calendar.current.isDateInTomorrow(date)
            ? "tomorrow" : Calendar.current.isDateInToday(date) ? "today" : date.formatted(.dateTime.month().day())
        return "Deleted \(day) at \(time(date))"
    }
}

private struct VoiceReview: View {
    let id: UUID
    @State var clip: NewVoice.Clip?
    let remove: () -> Void
    @Environment(SyncStore.self) private var sync
    @Environment(PlaybackStore.self) private var playback
    @Environment(ReadStore<SettingsView>.self) private var settings
    @Environment(OutsideThreadDoor.self) private var door
    @State private var playing: Task<Void, Never>?
    @State private var isSaving = false
    @State private var failure: String?
    @State private var attempt = 0

    private var playerID: String { "new-voice-\(id)" }

    var body: some View {
        VStack(alignment: .leading, spacing: Metrics.Spacing.m) {
            Text("Who is this?").font(.heading).foregroundStyle(Palette.fg)
            if let clip {
                HStack(spacing: Metrics.Spacing.m) {
                    let active = playback.playingID == playerID
                    Button {
                        if active { stop() } else { play(clip.audio) }
                    } label: {
                        Glyph(active ? .stop : .play, size: Metrics.Spacing.l)
                            .frame(width: Metrics.tapTarget, height: Metrics.tapTarget)
                            .background(Palette.fg, in: .circle).foregroundStyle(Palette.on)
                    }
                    .accessibilityLabel(active ? "Stop" : "Play")
                    if let words = clip.words { Text("“\(words)”").font(.body15).foregroundStyle(Palette.fg) }
                }
                HStack {
                    Button("Keep") { answer(keep: true) }.buttonStyle(.pill(.filled, isBusy: isSaving))
                    Button("Delete now") {
                        door.open(
                            .confirm(
                                .init(
                                    title: "Delete now?", message: "This can’t be undone.", action: "Delete now",
                                    isDestructive: true
                                ) {
                                    answer(keep: false)
                                }), zoom: .system)
                    }.buttonStyle(.pill(.quiet))
                }
                Text("Until then, Life doesn’t use what they said.").font(.line).foregroundStyle(Palette.muted)
            } else if failure == nil {
                PageLoading()
            }
            if let failure {
                Text(failure).font(.line).foregroundStyle(Palette.flag)
                if clip == nil { Button("Try again") { attempt += 1 }.buttonStyle(.pill(.quiet)) }
            }
        }
        .privacySensitive()
        .disabled(isSaving)
        .task(id: attempt) {
            guard clip == nil else { return }
            failure = nil
            do {
                guard settings.value?.recordingPrivacy?.myConversations == true, let client = sync.client else {
                    throw ServerClient.ClientError.notPaired
                }
                let loaded = try await client.newVoiceClip(id)
                guard !Task.isCancelled else { return }
                if let loaded { clip = loaded } else { remove() }
            } catch { failure = PhoneCopy.couldntLoadTheRecording }
        }
        .onDisappear {
            stop(); clip = nil
        }
    }

    private func play(_ data: Data) {
        stop()
        failure = nil
        playing = Task {
            let played = await playback.playVoiceSample(data, id: playerID)
            if !played && !Task.isCancelled { failure = PhoneCopy.couldntLoadTheRecording }
        }
    }

    private func stop() {
        playing?.cancel()
        playing = nil
        if playback.playingID == playerID { playback.stop() }
    }

    private func answer(keep: Bool) {
        guard !isSaving, settings.value?.recordingPrivacy?.myConversations == true, let client = sync.client else {
            failure = "Can’t reach your computer"; return
        }
        stop()
        isSaving = true
        Task {
            defer { isSaving = false }
            do {
                try await client.answerNewVoice(id, keep: keep)
                remove()
            } catch { failure = "Can’t reach your computer" }
        }
    }
}
