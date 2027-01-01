import Incidents
import LifeUI
import SwiftUI
import Upload

/// The owner's sound on its way to words: pendant, phone, computer, each with what it still holds, and one line saying
/// how it goes. A place that holds sound is lit; light runs along the path sound is taking.
struct SoundJourneyView: View {
    let journey: SoundJourney
    let reading: PendantReading

    private var standing: SoundJourney.Standing {
        guard journey.standing == .caughtUp else { return journey.standing }
        if reading.isSavingBacklog { return .leavingPendant }
        return reading.canReportNoBacklog ? .caughtUp : .checking
    }

    /// How it goes; with the computer away, how much waits for it, so the number under Phone explains itself.
    private var line: String {
        if standing == .computerAway, case .some(let held?) = journey.holding(.phone) {
            return "Computer offline. \(held.heldWords) waiting to upload."
        }
        return standing.words
    }

    var body: some View {
        VStack(spacing: Metrics.Spacing.m) {
            ViewThatFits(in: .horizontal) {
                HStack(alignment: .top, spacing: Metrics.Spacing.zero) {
                    stop(.pendant)
                    SoundPath(isMoving: journey.isMoving(from: .pendant)).frame(height: Metrics.chip)
                    stop(.phone)
                    SoundPath(isMoving: journey.isMoving(from: .phone)).frame(height: Metrics.chip)
                    stop(.computer)
                }
                VStack(alignment: .leading, spacing: Metrics.Spacing.m) {
                    ForEach(SoundJourney.Place.allCases, id: \.self) { place in
                        HStack(spacing: Metrics.Spacing.m) {
                            mark(place)
                            VStack(alignment: .leading, spacing: Metrics.Spacing.zero) { words(place) }
                        }
                        .modifier(SpokenStop(place: place, holding: journey.holding(place)))
                    }
                }
                .frame(maxWidth: .infinity, alignment: .leading)
            }
            Text(line).font(.line)
                .foregroundStyle(standing.needsOwner ? Palette.flag : Palette.muted)
                .multilineTextAlignment(.center).frame(maxWidth: .infinity)
                .contentTransition(.opacity)
                .accessibilityIdentifier("pendant.journey")
        }
        .box()
        .motion(Motion.standard, value: journey)
    }

    private func stop(_ place: SoundJourney.Place) -> some View {
        VStack(spacing: Metrics.Spacing.xs) {
            mark(place)
            words(place).fixedSize()
        }
        .frame(minWidth: 56)
        .modifier(SpokenStop(place: place, holding: journey.holding(place)))
    }

    private func mark(_ place: SoundJourney.Place) -> some View {
        let holding = journey.holding(place)
        return Circle().fill(holding.isLit ? Palette.fg : Palette.tint).frame(width: Metrics.chip, height: Metrics.chip)
            .overlay {
                Group {
                    switch place {
                    case .pendant: Circle().frame(width: Metrics.dot, height: Metrics.dot)
                    case .phone: Glyph(.phone, size: 15)
                    case .computer: Glyph(.mac, size: 15)
                    }
                }
                .foregroundStyle(holding.isLit ? Palette.bg : holding == .unknown ? Palette.faint : Palette.fg)
            }
    }

    @ViewBuilder private func words(_ place: SoundJourney.Place) -> some View {
        let holding = journey.holding(place)
        Text(place.name).font(.metaStrong).foregroundStyle(Palette.fg)
        // A tick where nothing waits, in the caption's own room, so a number arriving moves nothing.
        Text(holding.caption)
            .font(.meta)
            .foregroundStyle(holding.isLit ? Palette.fg.opacity(Metrics.Opacity.notSent) : Palette.muted)
            .monospacedDigit()
            .contentTransition(.numericText())
            .opacity(holding == .nothing ? 0 : 1)
            .overlay { if holding == .nothing { Glyph(.tick, size: 12).foregroundStyle(Palette.muted) } }
    }
}

/// Read as one: the place, then what it holds.
private struct SpokenStop: ViewModifier {
    let place: SoundJourney.Place
    let holding: SoundJourney.Holding

    func body(content: Content) -> some View {
        content.accessibilityElement(children: .ignore)
            .accessibilityLabel(place.name).accessibilityValue(holding.accessibilityWords)
    }
}

/// The way between two places: still dots, and while sound moves, a light running along them.
private struct SoundPath: View {
    let isMoving: Bool
    private static let dots = 5
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    var body: some View {
        TimelineView(.animation(paused: !isMoving || reduceMotion)) { context in
            let seconds = context.date.timeIntervalSinceReferenceDate
            let head = seconds.truncatingRemainder(dividingBy: Motion.soundRun) / Motion.soundRun
            HStack(spacing: Metrics.Spacing.compact) {
                ForEach(0..<Self.dots, id: \.self) { dot in
                    Circle().fill(Palette.fg).frame(width: Metrics.stepDot, height: Metrics.stepDot)
                        .opacity(isMoving ? glow(dot, head: head) : Metrics.Opacity.wash)
                }
            }
        }
        .frame(maxWidth: .infinity).accessibilityHidden(true)
    }

    /// Brightest at the running head, fading behind it.
    private func glow(_ dot: Int, head: Double) -> Double {
        guard !reduceMotion else { return Metrics.Opacity.pending }
        let behind = (head - Double(dot) / Double(Self.dots) + 1).truncatingRemainder(dividingBy: 1)
        return max(Metrics.Opacity.wash, 1 - behind * 2)
    }
}

extension SoundJourney.Place {
    fileprivate var name: String {
        switch self {
        case .pendant: "Pendant"
        case .phone: "Phone"
        case .computer: "Computer"
        }
    }
}

extension SoundJourney.Holding {
    fileprivate var isLit: Bool { if case .some = self { true } else { false } }

    fileprivate var caption: String {
        switch self {
        case .some(let duration?): duration.heldWords
        case .some(nil): "Queued"
        case .nothing: "0"
        case .unknown: "Unknown"
        }
    }

    fileprivate var accessibilityWords: String {
        switch self {
        case .some(let duration?): duration.heldWords
        case .some(nil): "Queued"
        case .nothing: "Nothing waiting"
        case .unknown: "Unknown"
        }
    }
}

extension Duration {
    /// "40 sec", "12 min", "1 hr 5 min".
    var heldWords: String {
        self < .seconds(60)
            ? formatted(.units(allowed: [.seconds], width: .abbreviated)) : shortWords
    }
}

extension SoundJourney.Standing {
    fileprivate var words: String {
        switch self {
        case .caughtUp: "All caught up"
        case .gaveUp(let duration): "\(duration.heldWords) failed to transcribe"
        case .leavingPendant: "Syncing from pendant"
        case .cooling: "Waiting for your iPhone to cool down"
        case .leavingPhone: "Uploading to your computer"
        case .gettingWords: "Transcribing"
        case .wordsLate(let since?):
            "Transcription delayed, oldest from \(since.formatted(date: .omitted, time: .shortened))"
        case .wordsLate(nil): "Transcription delayed"
        case .transcriptionOff: "Transcription is off. Audio is saved."
        case .computerAway: "Computer offline. Uploads paused."
        case .notPaired: "No computer connected"
        case .betweenSyncs: "Syncs automatically while open"
        case .preparingUpload: "Preparing upload"
        case .uploadFailed: "Upload failed. Retrying."
        case .waitingForSync: "Waiting for next sync"
        case .pendantAway: "Waiting for pendant"
        case .checking: "Checking…"
        }
    }
}
