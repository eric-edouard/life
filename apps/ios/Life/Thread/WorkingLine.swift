import AudioPipeline
import CaptureTypes
import LifeThreadState
import LifeTransport
import LifeUI
import SwiftUI

/// The line that says Life is on his ask. On a "Hey Life" ask it also says "Still listening", exactly while what he adds
/// without "Hey Life" is taken (`LifeThread.isStillListening`). A view of its own: the pendant's level moves it about
/// once a second, and nothing else in the thread.
struct WorkingLine: View {
    let entry: ThreadEntry
    let thread: LifeThread
    let line: StepsLine

    @Environment(CaptureStore.self) private var capture
    @Environment(SyncStore.self) private var sync
    @Environment(PlaybackStore.self) private var playback
    /// None in a preview.
    @Environment(LiveVoiceSession.self) private var talk: LiveVoiceSession?

    /// Still true for the padding after `isDeaf` ends: what the pendant hears then is kept from every ask too.
    @State private var wasDeaf = false

    /// A dictation, a live conversation, a recording played out loud or a paused pendant: his words would go to no ask.
    private var isDeaf: Bool {
        switch capture.status.recording {
        case .paused, .pauseRequested: true
        default: sync.isDictating || talk?.isHearing == true || playback.isHeardByPendant
        }
    }

    var body: some View {
        if thread.isHeyLifeRow(entry) {
            let isOn = !isDeaf && !wasDeaf && thread.isStillListening(on: entry)
            // Off, the bars rest: nothing unseen animates.
            HearingLine(line: line, isOn: isOn, level: isOn ? thread.stillListeningLevel : nil)
                .task(id: isDeaf) { await followDeafness() }
        } else {
            line
        }
    }

    private func followDeafness() async {
        guard !isDeaf else {
            wasDeaf = true
            return
        }
        guard wasDeaf else { return }
        do { try await Task.sleep(for: .milliseconds(PlaybackQuiet.paddingMillis)) } catch { return }
        wasDeaf = false
    }
}

/// `line` with the quiet "Still listening" at its end, under it at the largest text sizes. Its room is kept while it is
/// off, so nothing moves as it comes and goes.
struct HearingLine: View {
    let line: StepsLine
    let isOn: Bool
    /// The pendant's level while a voice is heard: the resting bars come alive, as while Life listens. Nil at rest.
    let level: Double?

    @Environment(\.dynamicTypeSize) private var dynamicTypeSize
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    private var layout: AnyLayout {
        dynamicTypeSize.isAccessibilitySize
            ? AnyLayout(VStackLayout(alignment: .leading, spacing: Metrics.Spacing.xs))
            : AnyLayout(HStackLayout(alignment: .firstTextBaseline, spacing: Metrics.Spacing.m))
    }

    var body: some View {
        layout {
            line
            HStack(spacing: Metrics.Spacing.xs) {
                HeyLifeMark(form: .listening, level: level, size: 13, isAnimated: level != nil)
                    .opacity(Metrics.Opacity.pending)
                Text(UICopy.stillListening)
                    .font(.meta)
                    .foregroundStyle(Palette.muted)
            }
            .fixedSize()
            .animation(reduceMotion ? Motion.yields : Motion.morph, value: level != nil)
            .opacity(isOn ? 1 : 0)
            .animation(reduceMotion ? Motion.yields : Motion.standard, value: isOn)
            .accessibilityElement(children: .combine)
            .accessibilityHidden(!isOn)
        }
    }
}
