import CaptureTypes
import Incidents
import LifeWire
import SwiftUI
import WidgetKit

@main
struct LifeWidgets: WidgetBundle {
    var body: some Widget {
        HomeWidget()
        OpenLifeWidget()
        OpenLifeControl()
        TalkToLifeControl()
        RecordingWidget()
        RecordingControl()
        LifeActivityWidget()
    }
}

/// Recording status on the Home Screen (small) and Lock Screen (circular, inline).
struct RecordingWidget: Widget {
    var body: some WidgetConfiguration {
        StaticConfiguration(kind: PendantSnapshot.widgetKind, provider: SnapshotProvider()) { entry in
            RecordingWidgetView(entry: entry)
        }
        .configurationDisplayName(GlanceCopy.pendantRecording)
        .description("Whether your Pendant is recording, and how recently it said so.")
        .supportedFamilies([.systemSmall, .accessoryCircular, .accessoryInline])
    }
}

nonisolated struct SnapshotEntry: TimelineEntry {
    let date: Date
    let snapshot: PendantSnapshot
    var pendantState: PendantState = .paired
}

/// Reads the snapshot the app writes. The app reloads timelines when what they show changes; entries here only
/// re-render when evidence turns "last known" or a pending request lapses.
nonisolated struct SnapshotProvider: TimelineProvider {
    func placeholder(in context: Context) -> SnapshotEntry {
        SnapshotEntry(
            date: .now,
            snapshot: PendantSnapshot(link: .connected, microphone: Observed(.recording, at: .now)),
            pendantState: .paired)
    }

    func getSnapshot(in context: Context, completion: @escaping (SnapshotEntry) -> Void) {
        completion(SnapshotEntry(date: .now, snapshot: Self.current, pendantState: PendantState.load()))
    }

    func getTimeline(in context: Context, completion: @escaping (Timeline<SnapshotEntry>) -> Void) {
        let now = Date.now
        let state = PendantState.load()
        let snapshot = Self.current
        guard state == .paired else {
            completion(
                Timeline(entries: [SnapshotEntry(date: now, snapshot: snapshot, pendantState: state)], policy: .never))
            return
        }
        let changes = [
            snapshot.recordingTurnsStale(now: now),
            snapshot.batteryCurrentUntil(now: now),
            snapshot.request.map { $0.since.addingTimeInterval(PendantSnapshot.requestExpiry) },
        ]
        let dates = [now] + changes.compactMap { $0 }.filter { $0 > now }.sorted()
        completion(
            Timeline(
                entries: dates.map { SnapshotEntry(date: $0, snapshot: snapshot, pendantState: state) },
                policy: .never))
    }

    private static var current: PendantSnapshot { PendantSnapshot.load() ?? PendantSnapshot(link: .notConnected) }
}

/// The Pendant screen's status sentence, small: "Recording." in the serif with how recently the Pendant said so, a
/// battery ring on the Lock Screen, and one line inline. Never fresher than the snapshot's evidence.
struct RecordingWidgetView: View {
    @Environment(\.widgetFamily) private var family
    let entry: SnapshotEntry

    private var snapshot: PendantSnapshot { entry.snapshot }
    private var pendantState: PendantState { entry.pendantState }
    private var now: Date { entry.date }
    private var reading: PendantSnapshot.RecordingReading { snapshot.recording(now: now) }
    private var pending: RecordingIntent? { snapshot.pendingRequest(now: now) }
    private var unpairedLabel: String { pendantState == .absent ? "No pendant" : "Pair a pendant" }

    var body: some View {
        Group {
            if pendantState != .paired {
                unpairedView
                    .widgetURL(pendantState.pairingLink)
            } else {
                switch family {
                case .accessoryCircular: circular
                case .accessoryInline:
                    Label {
                        inline
                    } icon: {
                        Image(systemName: snapshot.symbol(now: now))
                    }
                default: small
                }
            }
        }
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(pendantState == .paired ? snapshot.sentence(now: now) : unpairedLabel)
    }

    @ViewBuilder private var unpairedView: some View {
        switch family {
        case .accessoryCircular:
            ZStack {
                AccessoryWidgetBackground()
                VStack(spacing: Metrics.Spacing.hairlineGap) {
                    Image(systemName: pendantState == .absent ? "circle.dashed" : "plus.circle")
                        .font(.caption.weight(.semibold))
                        .accessibilityHidden(true)
                    Text(pendantState == .absent ? "None" : "Pair")
                        .font(AccessoryType.small)
                        .minimumScaleFactor(0.6)
                }
            }
            .containerBackground(.clear, for: .widget)
        case .accessoryInline:
            Label(unpairedLabel, systemImage: pendantState == .absent ? "circle.dashed" : "plus.circle")
        default:
            VStack(alignment: .leading, spacing: Metrics.Spacing.zero) {
                Text(GlanceCopy.pendant)
                    .font(.footnote.weight(.semibold))
                    .foregroundStyle(.secondary)
                    .lineLimit(1)
                Spacer(minLength: 0)
                Text(unpairedLabel)
                    .font(AccessoryType.headline)
                    .foregroundStyle(.primary)
                    .lineLimit(2)
                    .minimumScaleFactor(0.7)
                if pendantState.pairingLink != nil {
                    Text("Tap to add a pendant")
                        .font(.caption)
                        .foregroundStyle(.secondary)
                        .lineLimit(2)
                        .padding(.top, Metrics.Spacing.xs)
                }
            }
            .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .leading)
            .foregroundStyle(Palette.fg)
            .containerBackground(for: .widget) { Palette.bg }
        }
    }

    // MARK: Home Screen

    private var small: some View {
        VStack(alignment: .leading, spacing: Metrics.Spacing.zero) {
            HStack(spacing: Metrics.Spacing.s) {
                StatusDot(state: snapshot.dot(now: now), liveColor: Palette.flag)
                Text(GlanceCopy.pendant)
                    .font(.footnote.weight(.semibold))
                    .foregroundStyle(.secondary)
                    .lineLimit(1)
                    .minimumScaleFactor(0.7)
                Spacer(minLength: 4)
                if let battery = snapshot.battery {
                    BatteryFigure(percent: battery.value, isCurrent: snapshot.batteryIsCurrent(now: now))
                        .fixedSize()
                }
            }
            Spacer(minLength: 0)
            Text(snapshot.headline(now: now))
                .font(AccessoryType.headline)
                .foregroundStyle(isConfirmed || pending != nil ? .primary : .secondary)
                .lineLimit(2)
                .minimumScaleFactor(0.6)
            snapshot.evidence(now: now)
                .font(.caption)
                .foregroundStyle(.secondary)
                .lineLimit(2)
                .minimumScaleFactor(0.8)
                .padding(.top, Metrics.Spacing.xs)
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .leading)
        .foregroundStyle(Palette.fg)
        .containerBackground(for: .widget) {
            LinearGradient(
                colors: [Palette.bg.mix(with: Palette.flag, by: 0.12), Palette.bg], startPoint: .topLeading,
                endPoint: .bottomTrailing)
        }
    }

    private var isConfirmed: Bool {
        if case .confirmed = reading { true } else { false }
    }

    // MARK: Lock Screen

    private var circular: some View {
        Gauge(value: Double(snapshot.battery?.value ?? 0), in: 0...100) {
            Text(GlanceCopy.pendant)
        } currentValueLabel: {
            VStack(spacing: Metrics.Spacing.hairlineGap) {
                Image(systemName: snapshot.symbol(now: now))
                    .font(.caption.weight(.semibold))
                Text(circularCaption)
                    .font(AccessoryType.small)
                    .minimumScaleFactor(0.6)
            }
        }
        .gaugeStyle(.accessoryCircularCapacity)
        .widgetAccentable()
        .containerBackground(.clear, for: .widget)
    }

    private var circularCaption: String {
        if pending != nil { return "…" }
        return batteryText ?? "—"
    }

    private var inline: Text {
        let battery = batteryText.map { " · \($0)%" } ?? ""
        if pending != nil { return Text("\(snapshot.headline(now: now)) · waiting for Pendant") }
        return switch reading {
        case .confirmed(.recording, let at): Text("Rec · \(Text(.currentDate, format: .ago(at)))\(battery)")
        case .confirmed(let microphone, let at):
            Text("\(microphone.word) · since \(at.formatted(date: .omitted, time: .shortened))\(battery)")
        case .lastKnown(_, let at): Text("\(snapshot.headline(now: now)) · \(at.moment)\(battery)")
        case .unknown: Text("\(GlanceCopy.pendant) · \(snapshot.headline(now: now))")
        }
    }

    // MARK: Evidence

    /// The level, "~" when last known: paused, off or out of reach, the last level is still worth seeing.
    private var batteryText: String? {
        snapshot.battery.map { (snapshot.batteryIsCurrent(now: now) ? "" : "~") + "\($0.value)" }
    }
}

/// The app's battery glyph with the percentage, in grey when it's last known.
private struct BatteryFigure: View {
    let percent: Int
    let isCurrent: Bool
    private static let lowAtOrBelow = 20

    var body: some View {
        let isLow = percent <= Self.lowAtOrBelow && isCurrent
        HStack(spacing: Metrics.Spacing.xs) {
            BatteryGlyph(
                percent: percent, tone: isLow ? Palette.flag : Palette.fg, isCurrent: isCurrent, width: 22,
                trackColor: Palette.tint, dimColor: Palette.faint.opacity(Metrics.Opacity.dim),
                boltColor: Palette.fg, boltShadowColor: Palette.bg,
                terminalSpacing: Metrics.Spacing.xs / 4)
            Text("\(percent)%")
                .font(AccessoryType.caption)
                .foregroundStyle(isLow ? Palette.flag : .secondary)
        }
        .accessibilityHidden(true)
    }
}

#if DEBUG
    private let previewEntries: [SnapshotEntry] = {
        let now = Date.now
        let recent = now.addingTimeInterval(-6)
        let old = now.addingTimeInterval(-3_600)
        return [
            PendantSnapshot(
                link: .connected, microphone: Observed(.recording, at: recent), battery: Observed(82, at: recent)),
            PendantSnapshot(
                link: .connected, microphone: Observed(.paused, at: recent), battery: Observed(18, at: recent)),
            PendantSnapshot(
                link: .connected, microphone: Observed(.recording, at: recent),
                request: .init(intent: .pause, since: now, failed: false), battery: Observed(82, at: recent)),
            PendantSnapshot(
                link: .notConnected, microphone: Observed(.recording, at: old), battery: Observed(81, at: old)),
        ].map { SnapshotEntry(date: now, snapshot: $0) }
    }()

    #Preview("Home", as: .systemSmall) {
        RecordingWidget()
    } timeline: {
        for entry in previewEntries { entry }
    }

    #Preview("Lock Screen circular", as: .accessoryCircular) {
        RecordingWidget()
    } timeline: {
        for entry in previewEntries { entry }
    }

    #Preview("Lock Screen inline", as: .accessoryInline) {
        RecordingWidget()
    } timeline: {
        for entry in previewEntries { entry }
    }
#endif
