import CaptureTypes
import Capture
import Incidents
import LifeReadState
import LifeUI
import LifeWire
import PendantProtocol
import ServerAPI
import SourceStore
import SwiftUI
import Upload

func pendantRecordingLine(since: Date?) -> String {
    since.map { "Recording since \($0.formatted(date: .omitted, time: .shortened))" } ?? "Recording"
}

/// Both devices draw the same page. Only the device holding the pendant supplies controls.
struct PendantScreen<Controls: View, Details: View>: View {
    let isOn: Bool
    let isFlag: Bool
    let line: String?
    let latest: LatestTurns?
    var isVoiceServerReachable = true
    var allowsVoiceConfirmation = true
    var loadCandidates: (@Sendable ([OwnerVoiceTurnInput]) async throws -> OwnerVoiceExactCandidates)?
    var confirmOwnerVoice: (@MainActor @Sendable (OwnerVoiceCandidate) async throws -> OwnerVoiceConfirmation)?
    @ViewBuilder let controls: Controls
    @ViewBuilder let details: Details
    @Environment(Toasts.self) private var toasts: Toasts?
    @State private var readRow: String?

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: Metrics.gutter) {
                VStack(spacing: Metrics.Spacing.m) {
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
                    if let line {
                        Text(line).font(.line).foregroundStyle(isFlag ? Palette.flag : Palette.muted)
                            .multilineTextAlignment(.center)
                    }
                    controls
                }
                .frame(maxWidth: .infinity)
                details
                if let latest {
                    LatestTurnsView(
                        latest: latest, isVoiceServerReachable: isVoiceServerReachable,
                        allowsVoiceConfirmation: allowsVoiceConfirmation,
                        loadCandidates: loadCandidates, confirmOwnerVoice: confirmOwnerVoice
                    )
                    .padding(.top, Metrics.Spacing.m).appears(Motion.fade)
                }
            }
            .padding(.horizontal, Metrics.gutter).padding(.vertical, Metrics.Spacing.l)
            .padding(.top, toasts?.stack.holds(.connection) == true ? Metrics.tapTarget : Metrics.Spacing.zero)
            .readingWidth()
        }
        .scrollPosition(id: $readRow, anchor: .top)
        .scrollBounceBehavior(.basedOnSize)
        .scrollEdgeEffectStyle(.soft, for: .vertical)
        .background(Palette.bg)
    }
}

struct CapturePendantScreen: View {
    let capture: CaptureFacts
    /// What the voice server heard last, `nil` until it answered (`PendantView`).
    var latest: LatestTurns?
    var journey: SoundJourney?
    /// Where Hey Life stands (`PendantView`); nil draws no row.
    var heyLife: HeyLifeSetup?
    var isReadingHeyLife = false
    /// Live reachability of the paired computer's voice server (`PendantView.health`).
    var isVoiceServerReachable = true
    /// Optional overrides for synthetic poses and previews; live screens use `SyncStore.client`.
    var loadCandidates: (@Sendable ([OwnerVoiceTurnInput]) async throws -> OwnerVoiceExactCandidates)?
    var confirmOwnerVoice: (@MainActor @Sendable (OwnerVoiceCandidate) async throws -> OwnerVoiceConfirmation)?
    let actions: PendantActions
    var firmwareBusy = false

    @Environment(\.dismiss) private var dismiss
    @Environment(\.pageZoom) private var pageZoom
    @Environment(\.pageID) private var pageID
    @Environment(OutsideThreadDoor.self) private var door: OutsideThreadDoor?
    /// The recovery button tapped last, and what came of it (`RowState.tap`).
    @State private var recovering: Recovery?
    @State private var recovered = RowState.known
    @State private var zoomScope: UUID = .init()
    @State private var barPlaces = BarButtonPlaces()

    var body: some View {
        TimelineView(.explicit(capture.boundaries(after: .now))) { timeline in
            let now = timeline.date
            let reading = capture.reading(at: now)
            PendantScreen(
                isOn: (reading.state == .recording || reading.state == .syncing) && !reading.isFlag,
                isFlag: reading.isFlag, line: line(reading),
                latest: reading.state == .noPendant ? nil : latest,
                isVoiceServerReachable: isVoiceServerReachable,
                loadCandidates: loadCandidates, confirmOwnerVoice: confirmOwnerVoice
            ) {
                status(reading, now: now)
            } details: {
                if reading.state != .noPendant {
                    boxes(reading)
                    if let journey { SoundJourneyView(journey: journey, reading: reading) }
                    if capture.pairedKind == .omi { firmware }
                    OmiUpdateSection(startsFolded: !isLetGo)
                } else if let journey, journey.hasPhoneUploadsWaiting {
                    SoundJourneyView(journey: journey, reading: reading)
                }
            }
            .refreshes { await actions.refresh() }
            .safeAreaBar(edge: .bottom) { if reading.state == .noPendant { pairButton } }
            .background(Palette.bg)
        }
        .background(Palette.bg.ignoresSafeArea())
        .overlay { if let pageZoom { BarZoomSources(places: barPlaces, zoom: pageZoom) } }
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
            ToolbarItem(placement: .topBarTrailing) { settingsButton }.prefersVerticalRail()
        }
        .accessibilityIdentifier("pendant.sheet")
    }

    private var settingsButton: some View {
        let id = zoomID(zoomScope, "settings")
        return Button {
            door?.open(.settings(nil), zoom: .from(id))
        } label: {
            Glyph(.settings, size: 24)
                .foregroundStyle(Palette.fg)
                .contentShape(.circle)
        }
        .accessibilityLabel(GlanceCopy.settings)
        .accessibilityIdentifier("pendant.settings")
        .zoomPlace(id, in: barPlaces) { pageID.map { door?.isFrontLayer($0.uuidString) == true } ?? true }
    }

    // MARK: Status

    /// The pendant's page, like a profile (the lab's D): its light as a round face, its name, one line; pause at the
    /// end while it is fine; when it needs him, only the fix: why, and the answer that does it.
    private func status(_ reading: PendantReading, now: Date) -> some View {
        Group {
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
                    door?.openSettings(.area(.pendant), zoom: .from(zoomID(zoomScope, "pendant")))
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
            let heyLife = heyLife(reading)
            if showsRecordSwitch || heyLife != nil {
                SettingsBlock {
                    VStack(spacing: Metrics.Spacing.zero) {
                        if showsRecordSwitch {
                            SettingSwitchRow(title: "Recording", isOn: reading.pausedAt == nil) { records in
                                Task { await actions.setPaused(!records) }
                            }
                        }
                        if showsRecordSwitch, heyLife != nil {
                            Divider()
                        }
                        if let heyLife {
                            SettingsRowButton(
                                title: "Hey Life", detail: heyLife.line(isReading: isReadingHeyLife),
                                isFlagged: heyLife.next.needsHim, id: AID.heyLifeRow
                            ) { door?.openSettings(.ownerVoice, zoom: .from(zoomID(zoomScope, "voice"))) }
                            .pageZoomSource(zoomID(zoomScope, "voice"))
                        }
                    }
                }
                .padding(.top, Metrics.Spacing.s)
            }
            ForEach(
                reading.conditions.map {
                    (text: $0.means(for: capture.pairedKind ?? CaptureStore.pairedKind), condition: $0)
                }, id: \.text
            ) { text, condition in
                VStack(spacing: Metrics.Spacing.s) {
                    Text(text).font(.line).foregroundStyle(Palette.muted).multilineTextAlignment(.center)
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
                let guideSource = zoomID(zoomScope, "lightGuide")
                QuietChip(title: "What its light means") { door?.open(.pendantLightGuide, zoom: .from(guideSource)) }
                    .pageZoomSource(guideSource)
                    .accessibilityIdentifier("pendant.lightGuide.open")
            }
            // Below the conditions, so "Reconnected" stays while its condition goes.
            if recovering != nil { TapLine(state: recovered == .saving ? .known : recovered) }
        }
        .motion(
            Motion.standard,
            value: reading.conditions.map { $0.means(for: capture.pairedKind ?? CaptureStore.pairedKind) }
        )
        // "Still not fixed" holds only while the conditions it was about do.
        .onChange(of: reading.conditions.map { $0.means(for: capture.pairedKind ?? CaptureStore.pairedKind) }) {
            if case .refused = recovered { recovered = .known }
        }
    }

    /// Its true state and the step still missing, once a pendant is there; its firmware updating has the pendant alone.
    private func heyLife(_ reading: PendantReading) -> HeyLifeSetup? {
        guard reading.state != .noPendant, !firmwareBusy, var setup = heyLife else { return nil }
        setup.isPendantAway = capture.isAway(reading)
        return setup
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
        case .recording: return pendantRecordingLine(since: reading.since)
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
        let pairSource = zoomID(zoomScope, "pair")
        return Button("Pair a pendant") { door?.open(.pendantPair, zoom: .from(pairSource)) }.buttonStyle(
            .pill(.filled)
        )
        .pageZoomSource(pairSource)
        .accessibilityIdentifier("pendant.pair")
        .padding(.horizontal, Metrics.gutter).padding(.bottom, Metrics.Spacing.l)
    }
}
