import AppKit
import LifeAppCore
import LifeAppWire
import SwiftUI

/// The window's content: the step he is on, drawn over the brand's black.
struct SetupView: View {
    let setup: Setup
    @State private var isRetryingStart = false
    @State private var diagnosticsNote: String?
    @State private var diagnosticsFailed = false

    var body: some View {
        VStack(spacing: Brand.Spacing.none) {
            // The title bar is transparent: the traffic lights keep their band, and the page starts under it.
            Color.clear.frame(height: Brand.Size.titleBarHeight)
            step
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .background(Brand.bg)
        .foregroundStyle(Brand.fg)
        .task { await setup.host.progress.read() }
        .onChange(of: setup.catalog != nil && setup.host.progress.isReady ? setup.step : nil, initial: true) {
            _, step in
            if let step, step != .computer { setup.host.progress.reached(step) }
        }
    }

    @ViewBuilder private var step: some View {
        if setup.step == .move || setup.moveMode == .helper {
            MoveStep(setup: setup)
        } else if setup.catalog == nil {
            VStack(spacing: Brand.Spacing.m) {
                if let failure = setup.supervisor.helperFailure {
                    Text(failure.reason).font(Brand.sans(Brand.TextSize.line))
                    HStack(spacing: Brand.Spacing.s) {
                        Chip(words: isRetryingStart ? "Trying again…" : "Try again") {
                            guard !isRetryingStart else { return }
                            isRetryingStart = true
                            Task {
                                defer { isRetryingStart = false }
                                await setup.start()
                            }
                        }
                        .disabled(isRetryingStart)
                        QuietChip(words: "Save diagnostics") {
                            switch SetupView.exportDiagnostics(for: setup) {
                            case .success(let name):
                                diagnosticsFailed = false
                                diagnosticsNote = "Saved \(name) to Downloads."
                            case .failure:
                                diagnosticsFailed = true
                                diagnosticsNote = "Couldn’t save diagnostics."
                            }
                        }
                    }
                    if let diagnosticsNote {
                        Text(diagnosticsNote)
                            .font(Brand.sans(Brand.FontSize.small))
                            .foregroundStyle(diagnosticsFailed ? Brand.flag : Brand.muted)
                    }
                } else {
                    Spinner()
                    Text("Starting Life…").font(Brand.sans(Brand.TextSize.line))
                }
            }
        } else {
            switch setup.step {
            case .computer: ComputerStep(setup: setup)
            case .permissions: PermissionsStep(setup: setup)
            case .computerScreen: ComputerScreenStep(setup: setup)
            case .unlock: UnlockStep(setup: setup)
            case .you: YouStep(setup: setup)
            case .ai: AIStep(setup: setup)
            case .langs: LangsStep(setup: setup)
            case .sources: SourcesStep(setup: setup)
            case .messaging: MessagingStep(setup: setup)
            case .far: FarStep(setup: setup)
            case .power: PowerStep(setup: setup)
            case .backup: BackupStep(setup: setup)
            case .move: MoveStep(setup: setup)
            case .pair: PairStep(setup: setup)
            case .address: AddressStep(setup: setup)
            case .agents: AgentsStep(setup: setup)
            case .voice: VoiceStep(setup: setup)
            }
        }
    }

    @discardableResult
    internal static func exportDiagnostics(for setup: Setup) -> Result<String, any Error> {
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
            return .success(url.lastPathComponent)
        } catch {
            HelperRead.log(error)
            return .failure(error)
        }
    }
}
