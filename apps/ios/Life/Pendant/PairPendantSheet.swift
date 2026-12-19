import CaptureTypes
import Capture
import Incidents
import LifeUI
import SwiftUI

/// Pairing a pendant as a sheet: it looks nearby, then the checks as they pass (found, paired with this phone, first sync), then Paired, or Not paired with the reason. The phone takes the first pendant it finds, so nothing is picked.
struct PairPendantSheet: View {
    @Environment(CaptureStore.self) private var capture
    @Environment(\.dismiss) private var dismiss

    @State private var startedAt: Date?
    @State private var hasGivenUp = false

    private var connection: ConnectionState { capture.shown.connection }

    /// The first sync since this sheet opened: what makes Paired, for a resting Omi as for a ready Pendant.
    private var hasCaughtUp: Bool {
        startedAt.flatMap { since in capture.lastCaughtUp.map { !($0 < since) } } == true
    }

    private var phase: PendantPairing {
        .of(
            connection: connection, hasCaughtUp: hasCaughtUp, hasGivenUp: hasGivenUp,
            firmwareRevision: capture.shown.firmwareRevision)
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

    private func start() async {
        hasGivenUp = false
        await capture.discoverPendant { startedAt = .now }
    }

    private var title: String {
        switch phase {
        case .looking: GlanceCopy.pair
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
                Text("Hold its button until the light blinks blue.").font(.line).foregroundStyle(Palette.muted)
            }
        case .pairing, .paired:
            RowGroup(surface: .sheet) { checks(failedAt: nil) }
        case .failed(let reason):
            VStack(alignment: .leading, spacing: Metrics.Spacing.l) {
                if connection != .scanTimedOut { RowGroup(surface: .sheet) { checks(failedAt: 1) } }
                Text(reason).font(.line).foregroundStyle(Palette.muted)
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
        case .pairing:
            Button(PhoneCopy.pairing) {}.buttonStyle(.pill(.filled, isBusy: true))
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
            if phase() != .paired { hasGivenUp.wrappedValue = true }
        }
    }
}
