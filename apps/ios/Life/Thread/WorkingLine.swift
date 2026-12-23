import CaptureTypes
import LifeThreadState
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

    /// A dictation, a recording played out loud or a paused pendant: his words would go to no ask.
    private var isDeaf: Bool {
        switch capture.status.recording {
        case .paused, .pauseRequested: true
        default: sync.isDictating || playback.isHeardByPendant
        }
    }

    var body: some View {
        if thread.isHeyLifeRow(entry) {
            let isOn = !isDeaf && thread.isStillListening(on: entry)
            // Off, the bars rest: nothing unseen animates.
            HearingLine(line: line, isOn: isOn, level: isOn ? thread.stillListeningLevel : nil)
        } else {
            line
        }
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
