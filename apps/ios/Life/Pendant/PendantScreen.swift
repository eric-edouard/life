import CaptureTypes
import Capture
import Incidents
import LifeReadState
import LifeUI
import LifeWire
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
    /// Local Hey Life readiness (`read_hey_life_readiness`); `nil` hides the card on older hosts.
    var readiness: HeyLifeReadiness?
    /// Live reachability of the paired computer's voice server (`PendantView.health`).
    var isVoiceServerReachable = true
    var isAIAccountExpired = false
    var isReadinessActionBusy = false
    var onReadinessAction: ((HeyLifeReadinessModel.Blocker) -> Void)?
    /// Optional overrides for synthetic poses and previews; live screens use `SyncStore.client`.
    var loadCandidates: (@Sendable ([OwnerVoiceTurnInput]) async throws -> OwnerVoiceExactCandidates)?
    var confirmOwnerVoice: (@MainActor @Sendable (OwnerVoiceCandidate) async throws -> OwnerVoiceConfirmation)?
    let actions: PendantActions
    var offersVoiceSetup = false
    var firmwareBusy = false

    @Environment(\.dismiss) private var dismiss
    @Environment(\.pageZoom) private var pageZoom
    @Environment(OutsideThreadDoor.self) private var door: OutsideThreadDoor?
    /// The recovery button tapped last, and what came of it (`RowState.tap`).
    @State private var recovering: Recovery?
    @State private var recovered = RowState.known
    /// The row he reads at the top of the page, which stays put when new speech lands above it.
    @State private var readRow: String?
    @State private var zoomScope: UUID = .init()

    var body: some View {
        TimelineView(.explicit(capture.boundaries(after: .now))) { timeline in
            let now = timeline.date
            let settings = Settings.shared.alerts
            let reading = PendantReading(
                status: capture.status, context: capture.context, recordingSince: capture.recordingSince,
                lowBatteryPercent: settings.lowBattery ? settings.lowBatteryPercent : nil, now: now)
            let isOmiResting = if case .resting = capture.status.connection { true } else { false }
            let isPendantDisconnected =
                (reading.state == .notConnected && !isOmiResting) || reading.state == .outOfRange
            let readinessModel = HeyLifeReadinessModel(
                readiness: readiness,
                isPendantDisconnected: isPendantDisconnected,
                isAIAccountExpired: isAIAccountExpired
            )
            ScrollView {
                VStack(alignment: .leading, spacing: Metrics.gutter) {
                    status(reading, readinessModel: readinessModel, now: now)
                    if reading.state != .noPendant {
                        boxes(reading)
                        if let readinessModel, !readinessModel.isReady {
                            HeyLifeReadinessCard(
                                model: readinessModel,
                                isActionBusy: isReadinessActionBusy,
                                onAction: onReadinessAction
                            )
                        }
                        if offersVoiceSetup && !firmwareBusy { OwnerVoiceInvitation() }
                        if let journey { SoundJourneyView(journey: journey, reading: reading) }
                        if capture.pairedKind == .omi { firmware }
                        OmiUpdateSection(startsFolded: !isLetGo)
                        if let latest {
                            LatestTurnsView(
                                latest: latest,
                                isVoiceServerReachable: isVoiceServerReachable,
                                loadCandidates: loadCandidates,
                                confirmOwnerVoice: confirmOwnerVoice
                            )
                            .padding(.top, Metrics.Spacing.m).appears(Motion.fade)
                        }
                    }
                }
                .padding(.horizontal, Metrics.gutter).padding(.vertical, Metrics.Spacing.l)
                .readingWidth()
            }
            .scrollPosition(id: $readRow, anchor: .top)
            .scrollBounceBehavior(.basedOnSize)
            .scrollEdgeEffectStyle(.soft, for: .vertical)
            .refreshes { await actions.refresh() }
            .safeAreaBar(edge: .bottom) { if reading.state == .noPendant { pairButton } }
            .background(Palette.bg)
            .toolbar {
                // On the item: the system finds no zoom source inside one.
                if let pageZoom {
                    settingsItem.matchedTransitionSource(id: zoomID(zoomScope, "settings"), in: pageZoom)
                        .sharedBackgroundVisibility(.hidden)
                        .prefersVerticalRail()
                } else {
                    settingsItem.sharedBackgroundVisibility(.hidden).prefersVerticalRail()
                }
            }
        }
        .background(Palette.bg.ignoresSafeArea())
        .accessibilityIdentifier("pendant.sheet")
    }

    private var settingsItem: some ToolbarContent {
        ToolbarItem(placement: .topBarTrailing) {
            Button {
                door?.open(.settings(nil), zoomFrom: zoomID(zoomScope, "settings"))
            } label: {
                Glyph(.settings, size: 24)
                    .foregroundStyle(Palette.fg)
                    .frame(width: Metrics.tapTarget, height: Metrics.tapTarget)
                    .contentShape(.circle)
            }
            .buttonStyle(.plain)
            .glassEffect(.bar.interactive(), in: .circle)
            .accessibilityLabel(GlanceCopy.settings)
            .accessibilityIdentifier("pendant.settings")
        }
    }

    // MARK: Status

    /// The pendant's page, like a profile (the lab's D): its light as a round face, its name, one line; pause at the
    /// end while it is fine; when it needs him, only the fix: why, and the answer that does it.
    private func status(_ reading: PendantReading, readinessModel: HeyLifeReadinessModel?, now: Date) -> some View {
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
            if let line = line(reading) {
                Text(line).font(.line).foregroundStyle(reading.isFlag ? Palette.flag : Palette.muted)
                    .multilineTextAlignment(.center)
            }
            if reading.isSavingBacklog,
                case .catchingUp = SyncSummary(capture.status.sync, lastCaughtUp: capture.lastCaughtUp)
            {
                CatchUpLine(progress: capture.catchUp)
            }
            if reading.state != .noPendant, let battery = capture.battery(now: now) {
                BatteryLine(battery: battery)
            }
            if reading.state != .noPendant {
                Button {
                    door?.openSettings(.area(.pendant), zoomFrom: zoomID(zoomScope, "pendant"))
                } label: {
                    HStack(spacing: Metrics.Spacing.xs) {
                        Glyph(.settings, size: 13)
                        Text("Pendant settings").font(.metaStrong)
                    }
                    .foregroundStyle(Palette.fg.opacity(Metrics.Opacity.notSent))
                    .padding(.horizontal, Metrics.Spacing.m)
                    .frame(minHeight: Metrics.chip)
                    .glassEffect(.bar.interactive(), in: .rect(cornerRadius: Metrics.Radius.pill))
                    .frame(minHeight: Metrics.tapTarget)
                    .contentShape(.rect)
                }
                .buttonStyle(.plain)
                .pageZoomSource(zoomID(zoomScope, "pendant"))
                .accessibilityIdentifier("pendant.settings.section")
            }
            if capture.pairedKind == .omi, capture.status.completedBatchAt != nil, !reading.isFlag, !firmwareBusy {
                Text("A steady red light is normal between syncs off the charger.")
                    .font(.line).foregroundStyle(Palette.muted).multilineTextAlignment(.center)
                QuietChip(title: "Sync now") { Task { await actions.refresh() } }
            }
            if reading.lowBattery != nil { Text("Charge it soon.").font(.bodyStrong).foregroundStyle(Palette.flag) }
            let showsRecordSwitch =
                reading.conditions.isEmpty && (reading.state == .recording || reading.pausedAt != nil)
            let showsHeyLifeReady = reading.state != .noPendant && readinessModel?.isReady == true
            if showsRecordSwitch || showsHeyLifeReady {
                SettingsBlock {
                    VStack(spacing: Metrics.Spacing.zero) {
                        if showsRecordSwitch {
                            SettingSwitchRow(title: "Recording", isOn: reading.pausedAt == nil) { records in
                                Task { await actions.setPaused(!records) }
                            }
                        }
                        if showsRecordSwitch && showsHeyLifeReady {
                            Divider()
                        }
                        if showsHeyLifeReady {
                            Button {
                                door?.openSettings(.ownerVoice, zoomFrom: zoomID(zoomScope, "voice"))
                            } label: {
                                Row(title: "“Hey Life”") {
                                    HStack(spacing: Metrics.Spacing.xs) {
                                        Circle().fill(Palette.ok).frame(width: 7, height: 7)
                                        Text("Ready").font(.line).foregroundStyle(Palette.muted)
                                        RowValue()
                                    }
                                }
                            }
                            .buttonStyle(.plain)
                            .pageZoomSource(zoomID(zoomScope, "voice"))
                            .accessibilityIdentifier("heyLife.readiness.headline")
                        }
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
        if capture.pairedKind == .omi, reading.isSavingBacklog, !reading.isFlag {
            if case .catchingUp(let progress) = SyncSummary(capture.status.sync, lastCaughtUp: capture.lastCaughtUp) {
                let percent = min(99, Int(Double(progress.settled) * 100 / Double(progress.expected)))
                return "Syncing · \(percent)%"
            }
            return "Syncing"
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

    @ViewBuilder private var firmware: some View {
        let revision = capture.status.firmwareRevision
        if let version = OmiFirmwareUpdate.versionWords(revision) {
            if OmiFirmwareUpdate.skipsWirelessUpdate(model: capture.status.modelNumber, revision: revision) {
                DisclosureGroup {
                    VStack(alignment: .leading, spacing: Metrics.Spacing.s) {
                        Text(
                            "Recording, sync and “Hey Life” still work. Some Omis on this version can’t install an update when they restart. Life can’t tell which ones, so retrying wirelessly won’t help."
                        )
                        Text(
                            "Ask Omi support about service or replacement. Include your model (CV1) and firmware \(version)."
                        )
                        Text(verbatim: "help@omi.me").textSelection(.enabled).foregroundStyle(Palette.fg)
                    }
                    .padding(.vertical, Metrics.Spacing.s)
                } label: {
                    Text("Omi \(version) · Why wireless updates are off").frame(minHeight: Metrics.tapTarget)
                }
                .font(.line).foregroundStyle(Palette.muted)
            } else {
                Text("Omi firmware \(version)").font(.line).foregroundStyle(Palette.muted)
            }
        } else {
            Text("Omi firmware unknown").font(.line).foregroundStyle(Palette.muted)
        }
    }

    @ViewBuilder private func boxes(_ reading: PendantReading) -> some View {
        let omi =
            capture.pairedKind == .omi && reading.isReceivingAudio
            && OmiFirmware.freesOnDelivery(capture.status.firmwareRevision)
        if omi || !capture.incidents.isEmpty {
            VStack(spacing: Metrics.Spacing.m) {
                if omi {
                    OmiCustodyCard(isSaving: reading.isSavingBacklog)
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
}
