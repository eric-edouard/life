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

/// Both devices draw the same page. Only the device holding the pendant supplies controls.
struct PendantScreen<Controls: View, Details: View, Rows: View>: View {
    /// Its light as it shines now: lit only while it is known to record.
    let isOn: Bool
    /// The light's own colour when it says something else than recording.
    var led: Color?
    var isSquare = false
    let headline: String
    let isFlag: Bool
    let line: String?
    let latest: LatestTurns?
    var isVoiceServerReachable = true
    var allowsVoiceConfirmation = true
    var loadCandidates: (@Sendable ([OwnerVoiceTurnInput]) async throws -> OwnerVoiceExactCandidates)?
    var confirmOwnerVoice: (@MainActor @Sendable (OwnerVoiceCandidate) async throws -> OwnerVoiceConfirmation)?
    @ViewBuilder let controls: Controls
    @ViewBuilder let details: Details
    @ViewBuilder let rows: Rows
    @Environment(Toasts.self) private var toasts: Toasts?
    @State private var readRow: String?

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: Metrics.gutter) {
                VStack(spacing: Metrics.Spacing.m) {
                    PendantPicture(light: isOn ? 1 : 0, isHanging: true, isSquare: isSquare, led: led)
                        .frame(height: Metrics.Settings.pendantOnStatus)
                        .motion(Motion.standard, value: isOn)
                    Text(headline).font(.settingsTitle).foregroundStyle(Palette.fg)
                        .multilineTextAlignment(.center).fixedSize(horizontal: false, vertical: true)
                        .contentTransition(.opacity).motion(Motion.standard, value: headline)
                        .accessibilityAddTraits(.isHeader).accessibilityIdentifier("pendant.status")
                    if let line {
                        Text(line).font(.line).foregroundStyle(isFlag ? Palette.flag : Palette.muted)
                            .multilineTextAlignment(.center)
                    }
                    controls
                }
                .frame(maxWidth: .infinity)
                details
                rows
                // Last: it grows while he looks, and nothing above it moves.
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
        .navigationTitle(GlanceCopy.pendant)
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
    /// "I don't use one", while he hasn't said.
    var sayNone: (() -> Void)?

    @Environment(\.dismiss) private var dismiss
    @Environment(\.pageZoom) private var pageZoom
    @Environment(\.pageID) private var pageID
    @Environment(\.systemRailEdge) private var rail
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
                led: led(reading), isSquare: reading.state != .noPendant && capture.pairedKind == .limitless,
                headline: headline(reading), isFlag: reading.isFlag, line: line(reading),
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
            } rows: {
                if reading.state != .noPendant {
                    RemindAgain(ids: ["pendantFull"], about: "When it’s full")
                    let heyLife = heyLife(reading)
                    PendantSettingsRows(
                        place: .here, heyLife: heyLife?.line(isReading: isReadingHeyLife),
                        heyLifeNeedsHim: heyLife?.next.needsHim == true)
                } else {
                    PendantSettingsRows(place: .none)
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
            // In the Duo's rail on every page (the owner, 23 Dec 2026); elsewhere this page holds all its own settings.
            if rail != nil {
                ToolbarItem(placement: .topBarTrailing) { settingsButton }.prefersVerticalRail()
            }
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
            if capture.pairedKind == .omi, capture.status.completedBatchAt != nil, !reading.isFlag, !firmwareBusy {
                Text("A steady red light is normal between syncs off the charger.")
                    .font(.line).foregroundStyle(Palette.muted).multilineTextAlignment(.center)
                QuietChip(title: "Sync now") { Task { await actions.refresh() } }
            }
            if reading.lowBattery != nil { Text("Charge it soon.").font(.bodyStrong).foregroundStyle(Palette.flag) }
            let showsRecordSwitch =
                reading.conditions.isEmpty && (reading.state == .recording || reading.pausedAt != nil)
            if showsRecordSwitch {
                SettingsBlock {
                    SettingSwitchRow(title: "Recording", isOn: reading.pausedAt == nil) { records in
                        Task { await actions.setPaused(!records) }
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

    /// Its light's own colour, only where the light says something else than recording (`PendantLight`).
    private func led(_ reading: PendantReading) -> Color? {
        if reading.state == .full, capture.pairedKind == .limitless { return PendantLight.Colour.red.led }
        let isOn = (reading.state == .recording || reading.state == .syncing) && !reading.isFlag
        return isOn && capture.pairedKind == .omi ? PendantLight.Colour.blue.led : nil
    }

    /// The state, as the page's large words.
    private func headline(_ reading: PendantReading) -> String {
        if capture.pairedKind == .omi, reading.isSavingBacklog, !reading.isFlag { return "Syncing" }
        if case .resting = capture.status.connection, reading.state == .notConnected {
            if case .failed = capture.status.sync { return "Sync paused" }
            if capture.status.completedBatchAt != nil, !reading.isFlag, !firmwareBusy { return "Synced" }
        }
        switch reading.state {
        case .recording: return "Recording"
        case .notRecording: return reading.pausedAt == nil ? "Not recording" : "Paused"
        default: return String(reading.state.word.dropLast())
        }
    }

    /// The fact under it: since when, or how far.
    private func line(_ reading: PendantReading) -> String? {
        func clock(_ date: Date) -> String { date.formatted(date: .omitted, time: .shortened) }
        if capture.pairedKind == .omi, reading.isSavingBacklog, !reading.isFlag {
            guard case .catchingUp(let progress) = SyncSummary(capture.status.sync, lastCaughtUp: capture.lastCaughtUp),
                progress.expected > 0
            else { return nil }
            return "\(min(99, Int(Double(progress.settled) * 100 / Double(progress.expected))))%"
        }
        if case .resting = capture.status.connection, reading.state == .notConnected {
            if case .failed = capture.status.sync { return nil }
            if let at = capture.status.completedBatchAt, !reading.isFlag, !firmwareBusy {
                return "To this phone at \(clock(at))"
            }
        }
        switch reading.state {
        case .recording: return reading.since.map { "Since \(clock($0))" }
        case .notRecording: return reading.pausedAt.map { "Since \(clock($0))" }
        case .noPendant: return "It hears your day, so you never take notes."
        default: return nil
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
        return VStack(spacing: Metrics.Spacing.s) {
            Button("Pair a pendant") { door?.open(.pendantPair, zoom: .from(pairSource)) }
                .buttonStyle(.pill(.filled))
                .pageZoomSource(pairSource)
                .accessibilityIdentifier("pendant.pair")
            if let sayNone {
                Button("I don’t use one", action: sayNone).buttonStyle(.pill(.quiet))
                    .accessibilityIdentifier("pendant.noPendant")
            }
        }
        .padding(.horizontal, Metrics.gutter).padding(.bottom, Metrics.Spacing.l)
    }
}
