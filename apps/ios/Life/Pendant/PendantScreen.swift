import CaptureTypes
import Capture
import Incidents
import LifeUI
import OwnerSettings
import PendantProtocol
import ServerAPI
import SourceStore
import SwiftUI
import Upload

struct PendantScreen: View {
    let capture: CaptureFacts
    /// What the voice server heard last, `nil` until it answered (`PendantView`).
    var latest: LatestTurns?
    var journey: SoundJourney?
    let actions: PendantActions
    var offersVoiceSetup = false
    var firmwareBusy = false

    @Environment(\.dismiss) private var dismiss
    @Environment(OutsideThreadDoor.self) private var door: OutsideThreadDoor?
    /// The recovery button tapped last, and what came of it (`RowState.tap`).
    @State private var recovering: Recovery?
    @State private var recovered = RowState.known
    /// The row he reads at the top of the page, which stays put when new speech lands above it.
    @State private var readRow: String?

    var body: some View {
        TimelineView(.explicit(capture.boundaries(after: .now))) { timeline in
            let now = timeline.date
            let settings = Settings.shared.alerts
            let reading = PendantReading(
                status: capture.status, context: capture.context, recordingSince: capture.recordingSince,
                lowBatteryPercent: settings.lowBattery ? settings.lowBatteryPercent : nil, now: now)
            ScrollView {
                VStack(alignment: .leading, spacing: Metrics.gutter) {
                    status(reading, now: now)
                    if reading.state != .noPendant {
                        // Unfolded where the firmware gate let go of it; a quiet row while it syncs as usual.
                        if capture.pairedKind == .omi,
                            let version = OmiFirmwareUpdate.versionWords(capture.status.firmwareRevision)
                        {
                            let skipped = OmiFirmwareUpdate.skipsWirelessUpdate(
                                model: capture.status.modelNumber, revision: capture.status.firmwareRevision)
                            Text(
                                skipped
                                    ? "Omi firmware \(version). Life can’t update this version wirelessly. You can still sync and use “Hey Life”."
                                    : "Omi firmware \(version)"
                            )
                            .font(.line).foregroundStyle(Palette.muted)
                        }
                        OmiUpdateSection(startsFolded: !isLetGo)
                        if offersVoiceSetup && !firmwareBusy { OwnerVoiceInvitation() }
                        boxes
                        if let journey { SoundJourneyView(journey: journey) }
                        if let latest {
                            LatestTurnsView(latest: latest).padding(.top, Metrics.Spacing.m).appears(Motion.fade)
                        }
                    }
                }
                .padding(.horizontal, Metrics.gutter).padding(.vertical, Metrics.Spacing.l)
                .readingWidth()
            }
            .scrollPosition(id: $readRow, anchor: .top)
            .scrollBounceBehavior(.basedOnSize)
            .scrollEdgeEffectStyle(.soft, for: .vertical)
            .refreshable { await actions.refresh() }
            .safeAreaBar(edge: .bottom) { if reading.state == .noPendant { pairButton } }
            .background(Palette.sheet)
            .toolbar {
                if reading.state != .noPendant {
                    ToolbarItem(placement: .topBarLeading) { more }
                }
                CloseItem { dismiss() }
            }
        }
        .sheetStack()
        .background(Palette.sheet)
        .presentationBackground(Palette.sheet)
        .accessibilityIdentifier("pendant.sheet")
    }

    // MARK: Status

    /// The pendant's page, like a profile (the lab's D): its light as a round face, its name, one line; pause at the
    /// end while it is fine; when it needs him, only the fix: why, and the answer that does it.
    private func status(_ reading: PendantReading, now: Date) -> some View {
        VStack(spacing: Metrics.Spacing.m) {
            let isOn = (reading.state == .recording || reading.state == .syncing) && !reading.isFlag
            Circle().fill(Palette.tint).frame(width: Metrics.Tile.light, height: Metrics.Tile.light)
                .overlay {
                    if isOn {
                        StateDot(color: Palette.fg, isLit: true).scaleEffect(1.15)
                    } else {
                        StillRing(progress: 0)
                    }
                }
                .accessibilityHidden(true)
            Text(GlanceCopy.pendant).font(.profileName).accessibilityIdentifier("pendant.status")
            if capture.macDictatingSince != nil {
                Text("\(Image(systemName: "laptopcomputer")) Computer dictating").font(.line)
                    .foregroundStyle(Palette.muted).accessibilityIdentifier("pendant.macDictating")
            }
            if let line = line(reading) {
                Text(line).font(.line).foregroundStyle(reading.isFlag ? Palette.flag : Palette.muted)
                    .multilineTextAlignment(.center)
            }
            if case .catchingUp = SyncSummary(capture.status.sync, lastCaughtUp: capture.lastCaughtUp) {
                CatchUpLine(progress: capture.catchUp)
            }
            if reading.state != .noPendant, let battery = capture.battery(now: now) {
                BatteryLine(battery: battery)
            }
            if capture.pairedKind == .omi, capture.status.completedBatchAt != nil, !reading.isFlag, !firmwareBusy {
                Text("A steady red light is normal between syncs off the charger.")
                    .font(.line).foregroundStyle(Palette.muted).multilineTextAlignment(.center)
                QuietChip(title: "Sync now") { Task { await actions.refresh() } }
            }
            if reading.lowBattery != nil { Text("Charge it soon.").font(.bodyStrong).foregroundStyle(Palette.flag) }
            if reading.conditions.isEmpty, reading.state == .recording || reading.pausedAt != nil {
                SettingsBlock {
                    SettingSwitchRow(title: "Pendant records", isOn: reading.pausedAt == nil) { records in
                        Task { await actions.setPaused(!records) }
                    }
                }
                .padding(.top, Metrics.Spacing.s)
            }
            ForEach(reading.conditions, id: \.means) { condition in
                VStack(spacing: Metrics.Spacing.s) {
                    Text(condition.means).font(.line).foregroundStyle(Palette.muted).multilineTextAlignment(.center)
                    if let moment = PendantLight.Moment(condition) {
                        LightHint(moment: moment, kind: capture.pairedKind, alignment: .center)
                    }
                    if let recovery = condition.recovery {
                        Button(recovery.title) {
                            guard recovered != .saving else { return }
                            recovering = recovery
                            Task { await RowState.tap($recovered) { await actions.recover(recovery) } }
                        }
                        .buttonStyle(
                            .pill(.filled, size: .row, isBusy: recovering == recovery && recovered == .saving)
                        )
                        .accessibilityIdentifier("pendant.recover.\(recovery)")
                    } else {
                        Text(condition.todo).font(.bodyStrong).multilineTextAlignment(.center)
                    }
                }
                .padding(.top, Metrics.Spacing.s)
            }
            // Only where the light explains a problem, never on a healthy pendant.
            if reading.conditions.contains(where: { condition in
                PendantLight.Moment(condition).flatMap { PendantLight.hint($0, kind: capture.pairedKind) } != nil
            }) {
                QuietChip(title: "What its light means") { door?.open(.pendantLightGuide) }
                    .accessibilityIdentifier("pendant.lightGuide.open")
            }
            // Below the conditions, so "Reconnected" stays while its condition goes.
            if recovering != nil { TapLine(state: recovered == .saving ? .known : recovered) }
        }
        .frame(maxWidth: .infinity)
        .motion(Motion.standard, value: reading.conditions.map(\.means))
        // "Still not fixed" holds only while the conditions it was about do.
        .onChange(of: reading.conditions.map(\.means)) { if case .refused = recovered { recovered = .known } }
    }

    /// The state in one line: since when it records, since when it does not.
    private func line(_ reading: PendantReading) -> String? {
        func clock(_ date: Date) -> String { date.formatted(date: .omitted, time: .shortened) }
        if case .catchingUp(let progress) = SyncSummary(capture.status.sync, lastCaughtUp: capture.lastCaughtUp),
            capture.pairedKind == .omi, !reading.isFlag
        {
            let percent = min(99, Int(Double(progress.settled) * 100 / Double(progress.expected)))
            return "Syncing to this phone · \(percent)%"
        }
        if case .resting = capture.status.connection, reading.state == .notConnected {
            if case .failed = capture.status.sync { return "Sync paused" }
            if let at = capture.status.completedBatchAt, !reading.isFlag, !firmwareBusy {
                return "Synced to this phone at \(clock(at))"
            }
        }
        switch reading.state {
        case .recording: return reading.since.map { "Recording since \(clock($0))" } ?? "Recording"
        case .notRecording: return reading.pausedAt.map { "Paused at \(clock($0))" } ?? "Not recording"
        case .noPendant: return nil
        default: return String(reading.state.word.dropLast())
        }
    }

    // MARK: Boxes, footer

    private var isLetGo: Bool { if case .busyElsewhere = capture.status.connection { true } else { false } }

    @ViewBuilder private var boxes: some View {
        let omi = capture.pairedKind == .omi && OmiFirmware.freesOnDelivery(capture.status.firmwareRevision)
        if omi || !capture.incidents.isEmpty {
            VStack(spacing: Metrics.Spacing.m) {
                if omi {
                    OmiCustodyCard(revision: capture.status.firmwareRevision, model: capture.status.modelNumber)
                }
                IncidentCards(incidents: capture.incidents, resolve: actions.resolve)
            }
            .motion(Motion.rise, value: capture.incidents.map(\.id))
        }
    }

    private var pairButton: some View {
        Button("Pair a pendant") { door?.open(.pendantPair) }.buttonStyle(.pill(.filled))
            .accessibilityIdentifier("pendant.pair")
            .padding(.horizontal, Metrics.gutter).padding(.bottom, Metrics.Spacing.l)
    }

    /// What he needs once in a long while, out of the way of the page.
    private var more: some View {
        Menu {
            Button("Replace this pendant") { door?.open(.pendantReplace) }
                .accessibilityIdentifier("pendant.replace")
        } label: {
            Glyph(.more)
        }
        .accessibilityLabel("More")
        .accessibilityIdentifier("pendant.more")
    }
}
