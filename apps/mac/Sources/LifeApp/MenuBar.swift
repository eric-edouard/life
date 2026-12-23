import LifeAppCore
import AppKit
import LifeAppWire
import LifeWire
import SwiftUI

/// The menu bar's window (the design's `.menu`): one row per integration he turned on, what needs him first, then what
/// Life would otherwise hide behind a step. Dark, always: the brand has no light mode.
struct MenuBar: View {
    let supervisor: Supervisor
    let updates: MacUpdates?
    @State private var checked = false
    @State private var didDiagnosticsFail = false

    private func retry(_ id: Supervisor.Failure.ID) { Task { await supervisor.retry(id) } }

    var body: some View {
        VStack(alignment: .leading, spacing: Brand.Spacing.none) {
            ForEach(supervisor.handoffs) { handoff in
                handoffRow(handoff)
            }
            if supervisor.loginItemNeedsApproval {
                VStack(alignment: .leading, spacing: Brand.Spacing.compact) {
                    Text("Allow Life to open at login so it stays running after a restart.")
                        .foregroundStyle(Brand.flag)
                        .fixedSize(horizontal: false, vertical: true)
                    HStack(spacing: Brand.Spacing.s) {
                        Chip(words: "Open Login Items") { supervisor.onOpenLoginItems?() }
                    }
                }.menuRow()
            }
            ForEach(supervisor.failures) { failure in
                VStack(alignment: .leading, spacing: Brand.Spacing.compact) {
                    Text(failure.reason)
                        .foregroundStyle(Brand.flag)
                        .fixedSize(horizontal: false, vertical: true)
                    HStack(spacing: Brand.Spacing.s) {
                        if failure.canRetry { Chip(words: "Try again") { retry(failure.id) } }
                        if failure.canDismiss { QuietChip(words: "Dismiss") { supervisor.dismiss(failure.id) } }
                    }
                }.menuRow()
            }
            if isLoadingIntegrations && supervisor.failures.isEmpty {
                HStack(spacing: Brand.Spacing.row) {
                    Spinner()
                    Text(supervisor.info == nil ? "Starting Life…" : "Checking connections…")
                        .font(Brand.sans(Brand.TextSize.heading))
                        .foregroundStyle(Brand.muted)
                }
                .menuRow()
            } else if rows.count > 5 {
                ScrollView {
                    integrationRowsList
                }
                .scrollIndicators(.automatic)
                .frame(maxHeight: Brand.Size.menuListMaxHeight)
            } else {
                integrationRowsList
            }
            if let model = supervisor.embedderModel,
                model.state == .downloading
                    || (supervisor.embedderPausedInMenu && model.state == .disabled)
                    || (supervisor.embedderResumedInMenu && model.state == .pending)
            {
                embedderRow(model)
            }
            Color.clear.frame(height: Brand.Spacing.compact)
            actions
        }
        .padding(Brand.Spacing.compact)
        .frame(width: Brand.Size.menuWidth)
        .font(Brand.sans(Brand.TextSize.line))
        .foregroundStyle(Brand.fg)
        .onDisappear { checked = false }
        .task { await refreshOnOpen() }
    }

    @ViewBuilder
    private func embedderRow(_ model: EmbedderModelStatus) -> some View {
        VStack(alignment: .leading, spacing: Brand.Spacing.xs) {
            if model.state == .downloading {
                let percent = Int((model.fraction * 100).rounded())
                let downloadedMB = Int((Double(model.downloadedBytes) / 1_048_576).rounded())
                let totalMB = max(1, Int((Double(model.totalBytes) / 1_048_576).rounded()))
                HStack(spacing: Brand.Spacing.row) {
                    Spinner()
                    Text("Downloading semantic search")
                        .font(Brand.sans(Brand.TextSize.line, Brand.Weight.semibold))
                    Spacer(minLength: Brand.Size.none)
                    Text("\(percent)%")
                        .font(Brand.sans(Brand.FontSize.caption))
                        .foregroundStyle(Brand.muted)
                        .monospacedDigit()
                }
                ProgressView(value: model.fraction)
                    .tint(Brand.fg)
                HStack(spacing: Brand.Spacing.s) {
                    Text("\(downloadedMB) of \(totalMB) MB · keyword search works now")
                        .font(Brand.sans(Brand.FontSize.caption))
                        .foregroundStyle(Brand.muted)
                    Spacer(minLength: Brand.Size.none)
                    QuietChip(words: "Pause") { Task { await supervisor.setSemanticModel(enabled: false) } }
                        .disabled(supervisor.embedderActionBusy)
                }
            } else if model.state == .pending {
                HStack(spacing: Brand.Spacing.row) {
                    Spinner()
                    Text("Resuming semantic search download…")
                        .font(Brand.sans(Brand.TextSize.line, Brand.Weight.semibold))
                }
                Text("Keyword search works now.")
                    .font(Brand.sans(Brand.FontSize.caption))
                    .foregroundStyle(Brand.muted)
            } else {
                Text("Semantic search download paused")
                    .font(Brand.sans(Brand.TextSize.line, Brand.Weight.semibold))
                Text("Keyword search works now. Resume anytime.")
                    .font(Brand.sans(Brand.FontSize.caption))
                    .foregroundStyle(Brand.muted)
                Chip(words: "Resume", small: true) { Task { await supervisor.setSemanticModel(enabled: true) } }
                    .disabled(supervisor.embedderActionBusy)
            }
        }
        .menuRow()
    }

    @ViewBuilder
    private func handoffRow(_ handoff: ComputerHandoff) -> some View {
        VStack(alignment: .leading, spacing: Brand.Spacing.xs) {
            HStack(alignment: .top, spacing: Brand.Spacing.row) {
                Circle()
                    .fill(Brand.flag)
                    .frame(width: Brand.Size.statusDot, height: Brand.Size.statusDot)
                    .padding(.top, Brand.Spacing.compact)
                VStack(alignment: .leading, spacing: Brand.Spacing.xs) {
                    Text(handoff.title)
                        .font(Brand.sans(Brand.TextSize.line, Brand.Weight.semibold))
                    if let detail = handoff.detail, !detail.isEmpty {
                        Text(detail)
                            .font(Brand.sans(Brand.FontSize.caption))
                            .foregroundStyle(Brand.muted)
                    }
                    if let steps = handoff.steps, !steps.isEmpty {
                        VStack(alignment: .leading, spacing: Brand.Spacing.xs) {
                            ForEach(Array(steps.enumerated()), id: \.offset) { index, step in
                                HStack(alignment: .firstTextBaseline, spacing: Brand.Spacing.compact) {
                                    Text(step.status == "done" ? "✓" : "\(index + 1).")
                                        .font(Brand.sans(Brand.FontSize.caption, Brand.Weight.semibold))
                                        .foregroundStyle(step.status == "done" ? Brand.ok : Brand.fg)
                                    Text(step.text)
                                        .font(Brand.sans(Brand.FontSize.caption))
                                        .foregroundStyle(step.status == "done" ? Brand.muted : Brand.fg)
                                }
                            }
                        }
                        .padding(.top, Brand.Spacing.xs)
                    }
                    HStack(spacing: Brand.Spacing.s) {
                        if let label = handoffActionLabel(handoff.action) {
                            Chip(words: label, small: true) { triggerHandoff(handoff) }
                        }
                        QuietChip(words: "Dismiss") { Task { await supervisor.dismissHandoff(handoff.id) } }
                    }
                    .padding(.top, Brand.Spacing.xs)
                }
                Spacer(minLength: Brand.Size.none)
            }
        }
        .menuRow()
    }

    private func handoffActionLabel(_ action: ComputerHandoff.Action) -> String? {
        switch action {
        case .access: "Open permission"
        case .messagesAutomation: "Check Messages"
        case .setupPage: "Open setup"
        case .nothingToOpen: nil
        }
    }

    private func triggerHandoff(_ handoff: ComputerHandoff) {
        switch handoff.action {
        case .setupPage(let page):
            SetupWindow.show(supervisor: supervisor, step: page)
        case .access, .messagesAutomation:
            Task { await supervisor.openHandoff(handoff.id) }
        case .nothingToOpen:
            break
        }
    }

    /// True right after launch while the supervisor is still reading Life's state or waiting for the gateway's first read.
    private var isLoadingIntegrations: Bool {
        supervisor.info == nil || (supervisor.info?.started == true && (!checked || !supervisor.integrationsLoaded))
    }

    /// The rows: nothing while Life isn't started, else what is broken or waits on him, then the list's own order.
    private var rows: [Integration] {
        guard checked, supervisor.info?.started == true, supervisor.integrationsFailure == nil else { return [] }
        let on = supervisor.integrations.filter(\.isSwitchedOn)
        return on.filter(needsHim) + on.filter { !needsHim($0) }
    }

    private func needsHim(_ i: Integration) -> Bool {
        i.state == .broken || i.state == .waitingOnUser
    }

    private var integrationRowsList: some View {
        VStack(alignment: .leading, spacing: Brand.Spacing.none) {
            ForEach(rows) { integration in
                IntegrationRow(
                    integration: integration,
                    onSignIn: integration.menuShowsSignIn
                        ? {
                            if let network = integration.network {
                                NetworkSignInWindow.show(
                                    network: network, title: integration.name, supervisor: supervisor)
                            }
                        } : nil,
                    openDiskAccess: {
                        if let url = URL(
                            string: "x-apple.systempreferences:com.apple.preference.security?Privacy_AllFiles")
                        {
                            NSWorkspace.shared.open(url)
                        }
                    }
                )
            }
        }
    }

    private var actions: some View {
        VStack(alignment: .leading, spacing: Brand.Spacing.none) {
            HStack(spacing: Brand.Spacing.none) {
                Menu("Imports") {
                    if Setup.canImportWhatsApp(supervisor.integrations) {
                        Button("Older WhatsApp chats…") {
                            SetupWindow.show(supervisor: supervisor, step: SetupStep.messaging.rawValue)
                        }
                    }
                    Button("Voice recordings…") { Task { await archive("import") } }
                }
                .menuStyle(.borderlessButton)
                .fixedSize()
                Spacer()
                Menu("Voice") {
                    Button("Export recordings…") { Task { await archive("export") } }
                }
                .menuStyle(.borderlessButton)
                .fixedSize()
                Spacer(minLength: Brand.Size.none)
            }
            .menuRow()
            setupButton("AI accounts…", step: .agents)
            setupButton("Set up Life…", step: Setup.startPage(supervisor.info))
            setupButton("Pair an app…", step: .pair)
            if supervisor.info?.started == true { setupButton("Teach Life your voice…", step: .voice) }
            if let updates { UpdateRow(updates: updates) }
            Button("Save diagnostics") { exportDiagnostics() }
                .buttonStyle(.plain)
                .menuRow()
            if didDiagnosticsFail {
                Text("Life couldn’t save diagnostics.")
                    .font(Brand.sans(Brand.FontSize.small))
                    .foregroundStyle(Brand.flag)
                    .menuRow()
            }
            Button("Quit Life") {
                // Never sleep's guard (the watcher) stops with Life, so Life's own hold goes too: a closed Mac in a bag
                // never stays awake unwatched. Lifted after the watcher stops, so no tick holds it again; an update's
                // restart holds it again at once.
                supervisor.stop()
                Task {
                    _ = await Helper.run(["settings", "never-sleep", "lift"])
                    NSApp.terminate(nil)
                }
            }
            .buttonStyle(.plain)
            .menuRow()
        }
        .font(Brand.sans(Brand.TextSize.line, Brand.Weight.semibold))
    }

    private func exportDiagnostics() {
        let downloads: URL =
            FileManager.default.urls(for: .downloadsDirectory, in: .userDomainMask).first
            ?? FileManager.default.temporaryDirectory
        let summary: DiagnosticsExport.Summary = supervisor.diagnosticsSummary(
            currentStep: SetupWindow.currentStep
        )
        do {
            let url: URL = try DiagnosticsExport.writeArchive(
                to: downloads, summary: summary, events: SetupWindow.recentDiagnosticsEvents)
            NSWorkspace.shared.activateFileViewerSelecting([url])
            didDiagnosticsFail = false
        } catch {
            HelperRead.log(error)
            didDiagnosticsFail = true
        }
    }

    private func setupButton(_ title: String, step: SetupStep?) -> some View {
        Button(title) { SetupWindow.show(supervisor: supervisor, step: step?.rawValue) }
            .buttonStyle(.plain)
            .menuRow()
    }

    /// The owner chooses a voice recordings folder in the Mac's own panel.
    private func archive(_ verb: String) async {
        let url: URL?
        if verb == "export" {
            let panel = NSSavePanel()
            panel.nameFieldStringValue = "Voice export \(Date().formatted(.iso8601.year().month().day()))"
            panel.canCreateDirectories = true
            url = panel.runModal() == .OK ? panel.url : nil
        } else {
            let panel = NSOpenPanel()
            panel.canChooseDirectories = true
            panel.canChooseFiles = false
            panel.message = "Choose a folder made by Export recordings…"
            url = panel.runModal() == .OK ? panel.url : nil
        }
        guard let url else { return }
        await supervisor.perform(verb == "export" ? .voiceExport : .voiceImport) {
            await Helper.run(["voice", verb, url.path]).code
        }
        await supervisor.refreshIntegrations()
    }

    private func refreshOnOpen() async {
        await supervisor.refreshIntegrations()
        guard !Task.isCancelled else { return }
        checked = true
        await supervisor.refreshHandoffs()
        while !Task.isCancelled
            && (supervisor.embedderModel?.state == .downloading
                || (supervisor.embedderResumedInMenu && supervisor.embedderModel?.state == .pending))
        {
            do { try await Task.sleep(for: .seconds(2)) } catch { break }
            await supervisor.refreshEmbedderModel()
        }
    }
}
