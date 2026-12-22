import AppKit
import LifeAppCore
import LifeAppWire
import SwiftUI

/// The window's content: the step he is on, drawn over the brand's black.
struct SetupView: View {
    let setup: Setup

    var body: some View {
        VStack(spacing: Brand.Spacing.none) {
            // The title bar is transparent: the traffic lights keep their band, and the page starts under it.
            Color.clear.frame(height: Brand.Size.titleBarHeight)
            step
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .background(Brand.bg)
        .foregroundStyle(Brand.fg)
        .environment(\.colorScheme, .dark)
        .task { await setup.host.progress.read() }
        .onChange(of: setup.catalog != nil && setup.host.progress.isReady ? setup.step : nil, initial: true) {
            _, step in
            if let step, step != .computer { setup.host.progress.reached(step) }
        }
    }

    @ViewBuilder private var step: some View {
        if setup.catalog == nil {
            VStack(spacing: Brand.Spacing.m) {
                if let failure = setup.supervisor.helperFailure {
                    Text(failure.reason).font(Brand.sans(Brand.TextSize.line))
                    HStack(spacing: Brand.Spacing.s) {
                        Chip(words: "Try again") { Task { await setup.start() } }
                        QuietChip(words: "Copy diagnostics…") { SetupView.exportDiagnostics(for: setup) }
                    }
                } else {
                    Spinner()
                    Text("Starting Life…").font(Brand.sans(Brand.TextSize.line))
                }
            }
        } else if let closing = setup.closingState {
            ConnectedStep(setup: setup, state: closing)
        } else {
            switch setup.step {
            case .computer: ComputerStep(setup: setup)
            case .fullDiskAccess: FullDiskAccessStep(setup: setup)
            case .you: YouStep(setup: setup)
            case .ai: AIStep(setup: setup)
            case .langs: LangsStep(setup: setup)
            case .sources: SourcesStep(setup: setup)
            case .messaging: MessagingStep(setup: setup)
            case .far: FarStep(setup: setup)
            case .power: PowerStep(setup: setup)
            case .backup: BackupStep(setup: setup)
            case .pair: PairStep(setup: setup)
            case .address: AddressStep(setup: setup)
            case .agents: AgentsStep(setup: setup)
            case .unlock: UnlockStep(setup: setup)
            }
        }
    }

    internal static func exportDiagnostics(for setup: Setup) {
        let downloads: URL =
            FileManager.default.urls(for: .downloadsDirectory, in: .userDomainMask).first
            ?? FileManager.default.temporaryDirectory
        let summary: DiagnosticsExport.Summary = setup.supervisor.diagnosticsSummary(
            currentStep: setup.step
        )
        do {
            let url: URL = try DiagnosticsExport.writeArchive(
                to: downloads, summary: summary, events: setup.host.progress.recentEvents)
            NSWorkspace.shared.activateFileViewerSelecting([url])
        } catch {
            HelperRead.log(error)
        }
    }
}
