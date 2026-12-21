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

    var body: some View {
        VStack(spacing: Metrics.Spacing.l) {
            ViewThatFits(in: .horizontal) {
                HStack(alignment: .top, spacing: Metrics.Spacing.zero) {
                    stop(.pendant)
                    SoundPath(isMoving: journey.isMoving(from: .pendant)).frame(height: Metrics.disc)
                    stop(.phone)
                    SoundPath(isMoving: journey.isMoving(from: .phone)).frame(height: Metrics.disc)
                    stop(.computer)
                }
                VStack(alignment: .leading, spacing: Metrics.Spacing.s) {
                    ForEach(SoundJourney.Place.allCases, id: \.self) { place in
                        let value = journey.holding(place).words
                        Text(value.map { "\(place.name) · \($0)" } ?? place.name)
                            .font(.lineStrong).fixedSize(horizontal: false, vertical: true)
                    }
                }
            }
            Text(standing.words).font(.line)
                .foregroundStyle(standing.needsOwner ? Palette.flag : Palette.muted)
                .multilineTextAlignment(.center).frame(maxWidth: .infinity)
                .contentTransition(.opacity)
                .accessibilityIdentifier("pendant.journey")
        }
        .box()
        .motion(Motion.standard, value: journey)
    }

    private func stop(_ place: SoundJourney.Place) -> some View {
        let holding = journey.holding(place)
        let isLit = if case .some = holding { true } else { false }
        return VStack(spacing: Metrics.Spacing.s) {
            Circle().fill(isLit ? Palette.fg : Palette.tint).frame(width: Metrics.disc, height: Metrics.disc)
                .overlay {
                    Group {
                        switch place {
                        case .pendant: Circle().frame(width: Metrics.dot, height: Metrics.dot)
                        case .phone: Glyph(.phone)
                        case .computer: Glyph(.mac)
                        }
                    }
                    .foregroundStyle(isLit ? Palette.bg : holding == .unknown ? Palette.faint : Palette.fg)
                }
            // What it holds takes its name's line and its width, so nothing moves as sound comes and goes.
            ZStack {
                Text(place.name).hidden()
                Text(holding.words ?? place.name).foregroundStyle(Palette.fg).monospacedDigit()
                    .contentTransition(.numericText())
            }
            .font(.lineStrong).fixedSize()
        }
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(place.name).accessibilityValue(holding.words ?? "")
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
        case .phone: "This phone"
        case .computer: "Computer"
        }
    }
}

extension SoundJourney.Holding {
    fileprivate var words: String? {
        switch self {
        case .some(let duration?): duration.heldWords
        case .some(nil): "Some audio"
        case .nothing, .unknown: nil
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
        case .caughtUp: "No audio backlog"
        case .gaveUp(let duration): "\(duration.heldWords) couldn’t be turned into words"
        case .leavingPendant: "Saving earlier audio on this phone"
        case .cooling: "Waiting for your iPhone to cool before sending audio."
        case .leavingPhone: "Audio waiting to upload to your computer"
        case .gettingWords: "Turning audio into words"
        case .wordsLate(let since?):
            "Words are late. The oldest audio arrived at \(since.formatted(date: .omitted, time: .shortened))."
        case .wordsLate(nil): "Words are late"
        case .waitsForMac: "Words wait until your computer is awake"
        case .transcriptionOff: "Transcription is off. Your audio is kept."
        case .computerAway: "Your computer isn’t answering. Uploads will wait."
        case .notPaired: "Not connected to a computer. Uploads are off."
        case .betweenSyncs: "Life checks for new audio automatically while this screen is open."
        case .preparingUpload: "Waiting to upload audio to your computer."
        case .uploadFailed: "This phone couldn’t send audio. Life will try again."
        case .waitingForSync: "Waiting for the next sync"
        case .pendantAway: "Waiting for a reading from your pendant"
        case .checking: "Checking"
        }
    }
}
