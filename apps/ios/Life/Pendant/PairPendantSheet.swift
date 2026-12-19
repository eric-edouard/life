import CaptureTypes
import Capture
import Incidents
import LifeUI
import PendantProtocol
import SwiftUI

/// Pairing a pendant as a sheet: it looks nearby, then the checks as they pass (found, paired with this phone, first sync), then Paired, or Not paired with the reason. One pendant heard is taken; several ask which one is his (`PendantChoices`), so a neighbour's is never read.
struct PairPendantSheet: View {
    @Environment(CaptureStore.self) private var capture
    @Environment(\.dismiss) private var dismiss

    @State private var startedAt: Date?
    @State private var hasGivenUp = false

    private var connection: ConnectionState { capture.shown.connection }

    /// The known pendant's model; a first pairing scans for any, so its hints name each model.
    private var kind: DeviceKind? { capture.hasKnownPendant ? CaptureStore.pairedKind : nil }

    /// The first sync since this sheet opened: what makes Paired, for a resting Omi as for a ready Pendant.
    private var hasCaughtUp: Bool {
        startedAt.flatMap { since in capture.lastCaughtUp.map { !($0 < since) } } == true
    }

    private var phase: PendantPairing {
        .of(
            connection: connection, hasCaughtUp: hasCaughtUp, hasGivenUp: hasGivenUp,
            kind: capture.shown.deviceKind, firmwareRevision: capture.shown.firmwareRevision,
            modelNumber: capture.shown.modelNumber)
    }

    var body: some View {
        content
            .faces(phase)
            .sheetScroll {
                SheetHeader(title: title, color: color) { dismiss() }
            } buttons: {
                VStack(spacing: Metrics.Spacing.m) { buttons }.faces(phase)
            }
            .readingWidth()
            .background(Palette.sheet)
            .presentationBackground(Palette.sheet)
            .accessibilityIdentifier("pendant.pairSheet")
            .task { await start() }
            .givesUpPairing(since: startedAt, phase: { phase }, hasGivenUp: $hasGivenUp)
    }

    private func start(skippingTried: Bool = false) async {
        hasGivenUp = false
        await capture.discoverPendant(skippingTried: skippingTried) { startedAt = .now }
    }

    private func choose(_ pendant: DiscoveredPendant) {
        // The wait for it to pair starts at his pick.
        hasGivenUp = false
        startedAt = .now
        Task { await capture.choosePendant(pendant.id) }
    }

    private var title: String {
        switch phase {
        case .looking, .choosing: GlanceCopy.pair
        case .pairing: GlanceCopy.pairing
        case .paired: PhoneCopy.paired
        case .failed: PhoneCopy.notPaired
        }
    }

    private var color: Color {
        switch phase {
        case .paired: Palette.ok
        case .failed: Palette.flag
        default: Palette.fg
        }
    }

    @ViewBuilder private var content: some View {
        switch phase {
        case .looking:
            VStack(alignment: .leading, spacing: Metrics.Spacing.s) {
                Text("Looking nearby").font(.bodyStrong)
                LightHint(moment: .looking, kind: kind)
            }
        case .choosing(let heard):
            VStack(alignment: .leading, spacing: Metrics.Spacing.m) {
                PendantChoices(heard: heard, choose: choose) { Task { await start() } }
                LightHint(moment: .choosing, kind: kind)
            }
        case .pairing:
            VStack(alignment: .leading, spacing: Metrics.Spacing.m) {
                RowGroup(surface: .sheet) { checks(failedAt: nil) }
                LightHint(moment: .found, kind: kind)
            }
        case .paired:
            RowGroup(surface: .sheet) { checks(failedAt: nil) }
        case .failed(let reason):
            VStack(alignment: .leading, spacing: Metrics.Spacing.l) {
                if connection != .scanTimedOut { RowGroup(surface: .sheet) { checks(failedAt: 1) } }
                Text(reason).font(.line).foregroundStyle(Palette.muted)
                OmiUpdateSection(isPairing: true)
            }
        }
    }

    private func checks(failedAt: Int?) -> some View {
        let sync = startedAt.flatMap { since in capture.lastCaughtUp.flatMap { !($0 < since) ? $0 : nil } }
        let words = [
            "Found", "Paired with this phone",
            sync.map { "First sync, \($0.formatted(date: .omitted, time: .shortened))" } ?? "First sync",
        ]
        // A failure is always the second check: the pendant was found, it did not pair.
        return CheckLines(
            lines: CheckLine.lines(
                "pair", words,
                passed: failedAt == nil
                    ? PendantPairing.foundCount(connection: connection, hasCaughtUp: hasCaughtUp) : 1,
                failedAt: failedAt, isRunning: failedAt == nil)
        )
        .padding(Metrics.Spacing.l).frame(maxWidth: .infinity, alignment: .leading)
    }

    @ViewBuilder private var buttons: some View {
        switch phase {
        case .looking:
            Button(GlanceCopy.looking) {}.buttonStyle(.pill(.filled, isBusy: true))
            Button(PhoneCopy.cancel) { dismiss() }.buttonStyle(.pill(.quiet))
        case .choosing:
            Button(PhoneCopy.cancel) { dismiss() }.buttonStyle(.pill(.quiet))
        case .pairing:
            Button(PhoneCopy.pairing) {}.buttonStyle(.pill(.filled, isBusy: true))
            // A new one may be a neighbour's, heard alone: let go of it and look for another. Never his known one.
            if !capture.hasKnownPendant {
                Button("Not this one") { Task { await start(skippingTried: true) } }.buttonStyle(.pill(.quiet))
                    .accessibilityIdentifier("pendant.notThisOne")
            }
        case .paired:
            Button(GlanceCopy.done) { dismiss() }.buttonStyle(.pill(.filled)).accessibilityIdentifier(
                "pendant.pair.done")
        case .failed:
            Button(connection == .scanTimedOut ? PhoneCopy.scanAgain : PhoneCopy.tryAgain) { Task { await start() } }
                .buttonStyle(.pill(.filled))
            Button(PhoneCopy.cancel) { dismiss() }.buttonStyle(.pill(.quiet))
        }
    }
}

extension View {
    /// Past the wait since `since` and not paired, the pairing is given up: the sheet and the onboarding alike. One mark,
    /// whatever the phase at that instant: a pendant found then lost later still fails (`PendantPairing.of`), never
    /// spins on.
    func givesUpPairing(
        since: Date?, phase: @escaping () -> PendantPairing, hasGivenUp: Binding<Bool>
    ) -> some View {
        task(id: since) {
            guard since != nil else { return }
            try? await Task.sleep(for: .seconds(CaptureCondition.noPendantAfter))
            guard !Task.isCancelled else { return }
            // Choosing waits for his pick, which starts the wait again.
            switch phase() {
            case .paired, .choosing: break
            default: hasGivenUp.wrappedValue = true
            }
        }
    }
}
