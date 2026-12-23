import LifeNavigation
import Incidents
import LifeReadState
import LifeUI
import LifeWire
import SwiftUI

/// Pairing a pendant as a sheet (`PairPendant`): it starts looking as it opens.
struct PairPendantSheet: View {
    @Environment(CaptureStore.self) private var capture
    @Environment(\.dismiss) private var dismiss
    @State private var hasStarted = true

    var body: some View {
        let isUpdating = capture.omiUpdate.state.isRunning
        PairPendant(hasStarted: $hasStarted, canSkip: true) { dismiss() }
            .sheetScroll { SheetHeader { if !isUpdating { dismiss() } } }
            .readingWidth()
            .background(Palette.sheet)
            .presentationBackground(Palette.sheet)
            .accessibilityIdentifier("pendant.pairSheet")
            .interactiveDismissDisabled(isUpdating)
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

/// Post-pair pendant prompt shown only when the paired computer still needs transcription setup (`langs`), e.g.
/// incapable Macs, Windows PCs, or incomplete cloud voice settings. Silent on capable Macs where `init` already seeded
/// local voice. Whoever shows it reads the settings.
struct PendantTranscriptionPrompt: View {
    @Environment(ReadStore<SettingsView>.self) private var settings: ReadStore<SettingsView>?

    var body: some View {
        Group {
            if let view = settings?.value,
                let words = view.macStepWords
            {
                let needed = view.macSteps(in: "pendant").filter(\.status.needsHim)
                if !needed.isEmpty {
                    RowGroup(surface: .sheet) {
                        MacStepRows(steps: needed, words: words)
                            .padding(Metrics.Spacing.l)
                    }
                    .accessibilityIdentifier("pendant.pair.transcriptionPrompt")
                }
            }
        }
    }
}
