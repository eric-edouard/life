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
struct PendantScreen<Facts: View, Action: View, Details: View, Rows: View>: View {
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
    /// False where there never is an action: on the Mac, and with no pendant.
    var hasAction = true
    var loadCandidates: (@Sendable ([OwnerVoiceTurnInput]) async throws -> OwnerVoiceExactCandidates)?
    var confirmOwnerVoice: (@MainActor @Sendable (OwnerVoiceCandidate) async throws -> OwnerVoiceConfirmation)?
    /// Lines kept for what is known of it: an Omi's light takes one more to explain.
    var factLines = 3
    /// What is known of it, under its line: its lines keep their room, so what they say moves nothing below.
    @ViewBuilder let facts: Facts
    /// The one thing to do. Its room stays, whether there is something to do or not.
    @ViewBuilder let action: Action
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
                    ZStack(alignment: .top) {
                        VStack(spacing: Metrics.Spacing.xs) {
                            ForEach(1..<factLines, id: \.self) { _ in Text(verbatim: " ").font(.line) }
                            Text(verbatim: " ").font(.bodyStrong)
                        }
                        .hidden()
                        VStack(spacing: Metrics.Spacing.xs) {
                            if let line {
                                Text(line).font(.line).foregroundStyle(isFlag ? Palette.flag : Palette.muted)
                                    .multilineTextAlignment(.center)
                            }
                            facts
                        }
                    }
                    if hasAction {
                        // The clear view keeps the room when there is no action: a frame around nothing is nothing.
                        ZStack {
                            Color.clear.frame(height: Metrics.Settings.row)
                            action
                        }
                        .frame(maxWidth: .infinity)
                    }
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
    @State private var recovering: CaptureCondition.Recovery?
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
                hasAction: reading.state != .noPendant || !reading.conditions.isEmpty,
                loadCandidates: loadCandidates, confirmOwnerVoice: confirmOwnerVoice,
                factLines: capture.pairedKind == .omi ? 4 : 3
            ) {
                facts(reading, now: now)
            } action: {
                action(reading)
            } details: {
                if reading.state != .noPendant {
                    if !reading.conditions.isEmpty, isCatchingUp(reading) { CatchUpLine(progress: capture.catchUp) }
                    // The first is the page's own facts and action.
                    ForEach(reading.conditions.dropFirst().map { (text: means($0), condition: $0) }, id: \.text) {
                        text, condition in
                        VStack(spacing: Metrics.Spacing.s) {
                            Text(text).font(.line).foregroundStyle(Palette.muted)
                            lightHint(condition)
                            fix(condition)
                        }
                        .multilineTextAlignment(.center).frame(maxWidth: .infinity)
                    }
                    boxes(reading)
                    if let journey { SoundJourneyView(journey: journey, reading: reading) }
                    if capture.pairedKind == .omi {
                        Text("A steady red light is normal between syncs off the charger.")
                            .font(.line).foregroundStyle(Palette.muted)
                        firmware
                    }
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
            door?.open(.settings(.root(nil)), zoom: .from(id))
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

    private func means(_ condition: CaptureCondition) -> String {
        condition.means(for: capture.pairedKind ?? CaptureStore.pairedKind)
    }

    /// Its first problem, else how a long sync goes, what came of his tap, and always its battery.
    @ViewBuilder private func facts(_ reading: PendantReading, now: Date) -> some View {
        let condition = reading.conditions.first
        let hasTapped = recovering != nil && recovered != .known && recovered != .saving
        Group {
            if let condition {
                Text(means(condition)).font(.line).foregroundStyle(Palette.muted).multilineTextAlignment(.center)
                if !hasTapped { lightHint(condition) }
            } else if isCatchingUp(reading) {
                CatchUpLine(progress: capture.catchUp)
            }
            if hasTapped { TapLine(state: recovered) }
            if reading.state != .noPendant, let battery = capture.battery(now: now) {
                BatteryLine(battery: battery, needsCharge: reading.lowBattery != nil)
            }
        }
        .motion(Motion.standard, value: reading.conditions.map(means))
        // "Still not fixed" holds only while the conditions it was about do.
        .onChange(of: reading.conditions.map(means)) {
            if case .refused = recovered { recovered = .known }
        }
    }

    @ViewBuilder private func lightHint(_ condition: CaptureCondition) -> some View {
        if let moment = PendantLight.Moment(condition) {
            LightHint(moment: moment, kind: capture.pairedKind, alignment: .center)
        }
    }

    private func isCatchingUp(_ reading: PendantReading) -> Bool {
        guard reading.isSavingBacklog,
            case .catchingUp = SyncSummary(capture.status.sync, lastCaughtUp: capture.lastCaughtUp)
        else { return false }
        return true
    }

    /// The fix while something is wrong, else Sync now for an Omi between syncs, else the Recording switch.
    @ViewBuilder private func action(_ reading: PendantReading) -> some View {
        if let condition = reading.conditions.first {
            fix(condition)
        } else if capture.pairedKind == .omi, capture.status.completedBatchAt != nil, !reading.isFlag, !firmwareBusy {
            Button("Sync now") { Task { await actions.refresh() } }.buttonStyle(.pill(.quiet, size: .row))
        } else if reading.state == .recording || reading.pausedAt != nil {
            SettingsBlock {
                SettingSwitchRow(title: "Recording", isOn: reading.pausedAt == nil) { records in
                    Task { await actions.setPaused(!records) }
                }
            }
        }
    }

    @ViewBuilder private func fix(_ condition: CaptureCondition) -> some View {
        if let recovery = condition.recovery {
            Button(recovery.title) {
                guard recovered != .saving else { return }
                recovering = recovery
                Task { await RowState.tap($recovered) { await actions.recover(recovery) } }
            }
            .buttonStyle(.pill(.filled, size: .row, isBusy: recovering == recovery && recovered == .saving))
            .accessibilityIdentifier("pendant.recover.\(recovery)")
        } else {
            Text(condition.todo).font(.bodyStrong).multilineTextAlignment(.center)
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
        // A problem, or a sync's bar, says it instead.
        if reading.state != .noPendant, !reading.conditions.isEmpty || isCatchingUp(reading) { return nil }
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
            Button("Pair a pendant") { door?.open(.pendant(.pair), zoom: .from(pairSource)) }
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
