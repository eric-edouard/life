import CaptureTypes
import Incidents
import LifeUI
import PendantProtocol
import SwiftUI
import Upload

/// A full pendant's sync, watched until it has room again. It asks for the sync and shows what the pendant reports;
/// closing it stops nothing.
struct PendantSyncSheet: View {
    let close: () -> Void
    @Environment(CaptureStore.self) private var capture
    @Environment(OutsideThreadDoor.self) private var door
    @State private var sync = PendantSync(since: .now)
    @State private var now = Date.now

    /// Often enough for "about 20 minutes to go".
    private static let look = Duration.seconds(15)

    var body: some View {
        let facts = facts
        PendantSyncLook(
            stage: sync.stage, left: left, toGo: capture.catchUp.timeLeft(now: now), share: share,
            isPaused: isPaused, kind: capture.guidanceKind, act: act,
            openGuide: { door.open(.pendant(.lightGuide), zoom: .system) }
        )
        .sheetScroll { SheetHeader(close: close) }
        .fittedSheet()
        .haptic(.success, trigger: sync.stage) { _, now in now == .done }
        .onAppear { ask() }
        .onChange(of: facts) { _, facts in sync.see(facts, now: .now) }
        .task { await follow() }
    }

    private var facts: PendantSync.Facts {
        let shown = capture.shown
        var phase = shown.sync
        // What screens read never says "caught up": the store keeps when it did.
        if phase == .idle, let caughtUp = capture.lastCaughtUp { phase = .caughtUp(at: caughtUp) }
        return .init(
            connection: shown.connection, sync: phase, isFull: capture.isPendantFull, isRoomKnown: shown.storage != nil,
            isBluetoothRestricted: capture.isBluetoothRestricted)
    }

    private var left: Duration? {
        capture.shown.backlog.flatMap { $0.value.pages > 0 ? $0.value.estimatedDuration : nil }
    }

    /// How much of its storage is still to sync; nil until it said.
    private var share: Double? {
        guard let pages = capture.shown.backlog?.value.pages, let all = capture.shown.storage?.value.totalPages, all > 0
        else { return nil }
        return min(Double(pages) / Double(all), 1)
    }

    private var isPaused: Bool { if case .paused = capture.shown.recording { true } else { false } }

    /// The page closing ends the looks, never the sync.
    private func follow() async {
        while !Task.isCancelled {
            now = .now
            sync.see(facts, now: now)
            do { try await Task.sleep(for: Self.look) } catch { return }
        }
    }

    private func act() {
        switch sync.stage {
        case .done: close()
        case .notAllowed: openAppSettings()
        // No button: nothing here can allow it.
        case .restricted: break
        case .looking, .running, .stopped, .phoneRefused, .notFound, .bluetoothOff, .noAnswer: ask()
        }
    }

    private func ask() {
        sync.startOver(at: .now)
        Task {
            switch capture.shown.connection {
            case .ready, .resting: await capture.syncNow()
            // Only he can turn it on or allow it: Life looks by itself then.
            case .bluetoothOff, .unauthorized, .unsupported: break
            default: await capture.reconnect()
            }
        }
    }
}

/// How the sync looks, whatever it reads.
struct PendantSyncLook: View {
    let stage: PendantSync.Stage
    /// The audio still on it, and about how long it takes; nil until they are known.
    var left: Duration?
    var toGo: Duration?
    /// How much of its storage is still to sync; nil: only that it is full is known.
    var share: Double?
    var isPaused = false
    /// Nil: which model it is isn't known.
    var kind: DeviceKind?
    let act: () -> Void
    let openGuide: () -> Void

    var body: some View {
        let words = PendantSyncWords(stage, left: left, toGo: toGo, isPaused: isPaused)
        VStack(spacing: Metrics.Spacing.m) {
            SetupStage(
                title: words.title, lead: words.lead, button: words.button, isBusy: words.isBusy,
                id: "pendant.sync.act", act: act
            ) { SyncPicture(share: stage == .done ? 0 : share, light: light, isUnread: light == nil && stage != .done) }
            if stage == .running { SettingsNoteLine(text: "You can close this. It goes on by itself.") }
            if stage == .notFound {
                Button("What its light means", action: openGuide).buttonStyle(.pill(.quiet))
                    .accessibilityIdentifier("pendant.lightGuide.open")
            }
        }
        .motion(Motion.standard, value: stage)
    }

    private var light: PendantLight.Colour? {
        switch stage {
        case .bluetoothOff, .notAllowed, .restricted, .notFound: nil
        case .done: kind == .omi ? .blue : .white
        case .looking, .running, .stopped, .phoneRefused, .noAnswer: .red
        }
    }
}

/// The pendant inside a ring of its storage, which empties as the audio comes in.
private struct SyncPicture: View {
    let share: Double?
    let light: PendantLight.Colour?
    /// The pendant isn't being heard: with no progress read, the ring stays empty.
    let isUnread: Bool

    private static let unit: CGFloat = Metrics.Settings.syncRing / 160

    var body: some View {
        let left = share ?? (isUnread ? 0 : 1)
        ZStack {
            ring(to: 1, Palette.tint)
            ring(to: left, Palette.fg).rotationEffect(.degrees(-90)).opacity(left > 0.01 ? 1 : 0)
            disc(44, Palette.frame)
            disc(38, Palette.line)
            disc(10, light?.led ?? Palette.frame)
        }
        .frame(width: Metrics.Settings.syncRing, height: Metrics.Settings.syncRing)
        .motion(Motion.standard, value: share)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(
            share.map { "\(Int(($0 * 100).rounded()))% of its storage is still to sync" }
                ?? (isUnread ? "How much is left isn’t known" : "Its storage is full")
        )
        .accessibilityAddTraits(.isImage)
    }

    private func ring(to share: Double, _ color: Color) -> some View {
        let diameter = 132 * Self.unit
        let style = StrokeStyle(lineWidth: 12 * Self.unit, lineCap: .round)
        return Circle().trim(from: 0, to: share).stroke(color, style: style)
            .frame(width: diameter, height: diameter)
    }

    private func disc(_ radius: CGFloat, _ color: Color) -> some View {
        Circle().fill(color).frame(width: radius * 2 * Self.unit, height: radius * 2 * Self.unit)
    }
}

#if DEBUG
    private struct SyncSample: View {
        let stage: PendantSync.Stage
        var left: Duration?
        var share: Double?
        var isPaused = false

        var body: some View {
            PendantSyncLook(
                stage: stage, left: left, toGo: left == nil ? nil : .seconds(420), share: share, isPaused: isPaused,
                act: { /* made up */  }, openGuide: { /* made up */  }
            )
            .padding(Metrics.gutter).background(Palette.raised)
        }
    }

    #Preview("Sync: looking") { SyncSample(stage: .looking) }
    #Preview("Sync: running") { SyncSample(stage: .running, left: .seconds(2_520), share: 0.6) }
    #Preview("Sync: running, dark") {
        SyncSample(stage: .running, left: .seconds(2_520), share: 0.6).preferredColorScheme(.dark)
    }
    #Preview("Sync: running, nothing measured") { SyncSample(stage: .running) }
    #Preview("Sync: stopped") { SyncSample(stage: .stopped, share: 0.4) }
    #Preview("Sync: this iPhone is full") { SyncSample(stage: .phoneRefused, share: 0.4) }
    #Preview("Sync: not found") { SyncSample(stage: .notFound) }
    #Preview("Sync: Bluetooth off") { SyncSample(stage: .bluetoothOff) }
    #Preview("Sync: Bluetooth not allowed") { SyncSample(stage: .notAllowed) }
    #Preview("Sync: no answer") { SyncSample(stage: .noAnswer) }
    #Preview("Sync: done") { SyncSample(stage: .done) }
    #Preview("Sync: done, dark") { SyncSample(stage: .done).preferredColorScheme(.dark) }
    #Preview("Sync: done, still paused") { SyncSample(stage: .done, isPaused: true) }
    #Preview("Sync: largest text") {
        ScrollView { SyncSample(stage: .running, left: .seconds(2_520), share: 0.6) }
            .dynamicTypeSize(.accessibility5)
    }
#endif
