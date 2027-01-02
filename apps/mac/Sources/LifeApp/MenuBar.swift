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
    let openLife, quit: () -> Void
    /// Opens setup at a page, and at a row of its Permissions page.
    var showSetup: @MainActor (Supervisor, String, PermissionID?) -> Void = {
        SetupWindow.show(supervisor: $0, step: $1, permissionRow: $2?.rawValue)
    }
    /// This Mac's permissions now, with the helper's (the quick ones, Screen Recording afresh) when asked. Never prompts.
    var readPermissions: @MainActor (Bool) async -> PermissionsSnapshot = {
        await SetupHost.readMacPermissions(includeQuick: $0)
    }
    @State private var checked = false
    @State private var didDiagnosticsFail = false
    @State private var isRestarting = false

    private func retry(_ id: Supervisor.Failure.ID) { Task { await supervisor.retry(id) } }

    private func restartLife() {
        guard !isRestarting else { return }
        isRestarting = true
        Task {
            defer { isRestarting = false }
            await supervisor.restart()
        }
    }

    @ViewBuilder var body: some View {
        // While its folder is locked, Life knows no role and starts nothing.
        if StorageState.shared.isOpen { content } else { lockedContent }
    }

    private var lockedContent: some View {
        VStack(alignment: .leading, spacing: Brand.Spacing.none) {
            Text(StorageState.shared.isConverting ? "Encrypting Life’s files…" : "Opening Life’s files…")
                .foregroundStyle(Brand.muted).menuRow()
            Button("Quit Life", action: quit).buttonStyle(.plain).menuRow()
        }
        .padding(Brand.Spacing.compact)
        .frame(width: Brand.Size.menuWidth)
        .font(Brand.sans(Brand.TextSize.line))
        .foregroundStyle(Brand.fg)
    }

    private var content: some View {
        let role = supervisor.currentRole
        return VStack(alignment: .leading, spacing: Brand.Spacing.none) {
            if role == .helper {
                helperActions
            } else if role == .parked {
                parkedActions
            } else if supervisor.isFrozen {
                frozenRow
                Color.clear.frame(height: Brand.Spacing.compact)
                frozenActions
            } else {
                normalContent
            }
        }
        .padding(Brand.Spacing.compact)
        .frame(width: Brand.Size.menuWidth)
        .font(Brand.sans(Brand.TextSize.line))
        .foregroundStyle(Brand.fg)
        .onDisappear { checked = false }
        .task { await refreshOnOpen() }
    }

    private var helperActions: some View {
        VStack(alignment: .leading, spacing: Brand.Spacing.none) {
            Button("Open Life", action: openLife)
                .buttonStyle(.plain)
                .menuRow()
            Button("This Mac…") {
                SetupWindow.show(supervisor: supervisor, step: SetupStep.move.rawValue, moveMode: .helper)
            }
            .buttonStyle(.plain)
            .menuRow()
            updateAction
            diagnosticsAndQuitActions
        }
        .font(Brand.sans(Brand.TextSize.line, Brand.Weight.semibold))
    }

    private var parkedActions: some View {
        VStack(alignment: .leading, spacing: Brand.Spacing.none) {
            Button("Open Life", action: openLife)
                .buttonStyle(.plain)
                .menuRow()
            Button("Move Life…") {
                SetupWindow.show(supervisor: supervisor, step: SetupStep.move.rawValue, moveMode: .resting)
            }
            .buttonStyle(.plain)
            .menuRow()
            updateAction
            diagnosticsAndQuitActions
        }
        .font(Brand.sans(Brand.TextSize.line, Brand.Weight.semibold))
    }

    @ViewBuilder
    private var updateAction: some View {
        if let updates {
            UpdateRow(updates: updates)
        } else if let main = MainUpdate.script() {
            MainUpdateRow(script: main)
        }
    }

    @ViewBuilder
    private var frozenRow: some View {
        VStack(alignment: .leading, spacing: Brand.Spacing.compact) {
            HStack(spacing: Brand.Spacing.row) {
                Circle()
                    .fill(Brand.flag)
                    .frame(width: Brand.Size.statusDot, height: Brand.Size.statusDot)
                Text("Life isn’t responding")
                    .font(Brand.sans(Brand.TextSize.line, Brand.Weight.semibold))
                    .foregroundStyle(Brand.flag)
            }
            HStack(spacing: Brand.Spacing.s) {
                Chip(words: isRestarting ? "Restarting…" : "Restart Life") { restartLife() }
                    .disabled(isRestarting)
            }
        }
        .menuRow()
    }

    private var frozenActions: some View {
        VStack(alignment: .leading, spacing: Brand.Spacing.none) {
            diagnosticsAndQuitActions
        }
        .font(Brand.sans(Brand.TextSize.line, Brand.Weight.semibold))
    }

    @ViewBuilder
    private var normalContent: some View {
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
        if supervisor.unlockDaemonNeedsApproval {
            VStack(alignment: .leading, spacing: Brand.Spacing.compact) {
                Text("Allow Life in the background so your phone can unlock this Mac.")
                    .foregroundStyle(Brand.flag)
                    .fixedSize(horizontal: false, vertical: true)
                HStack(spacing: Brand.Spacing.s) {
                    Chip(words: "Open Login Items") { supervisor.onOpenLoginItems?() }
                    QuietChip(words: "Open setup") {
                        SetupWindow.show(supervisor: supervisor, step: SetupStep.unlock.rawValue)
                    }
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
            }
            .menuRow()
            .onAppear {
                UiFailureReporter.shared.record("host_start", action: "shown") { _ = await Helper.run($0) }
            }
        }
        .onChange(of: supervisor.failures.isEmpty) { _, isEmpty in
            if isEmpty && supervisor.info?.started == true && supervisor.integrationsLoaded {
                UiFailureReporter.shared.clear("host_start")
            }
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
            showSetup(supervisor, page, nil)
        case .access:
            Task {
                let needsHelper = handoff.accessSteps.contains {
                    guard let id = PermissionID(wireName: $0.check) else { return false }
                    return id.isQuick || id == .screenRecording
                }
                let now = await readPermissions(needsHelper)
                // Free space has no row there: Life opens its own pane. All done: Life checks again and clears the step.
                if let row = handoff.nextAccessCheck(now).flatMap(PermissionID.init(wireName:)) {
                    showSetup(supervisor, SetupStep.permissions.rawValue, row)
                } else {
                    await supervisor.openHandoff(handoff.id)
                }
            }
        case .messagesAutomation:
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
        let on = supervisor.integrations.filter(showsInMenu)
        return on.filter(needsHim) + on.filter { !needsHim($0) }
    }

    private func showsInMenu(_ i: Integration) -> Bool {
        switch i.id {
        case "pendant": i.isSwitchedOn && i.isPendantPaired
        case "voice": i.state == .broken
        default: i.isSwitchedOn
        }
    }

    private var showsTeachVoice: Bool {
        supervisor.info?.showTeachVoice == true
            || supervisor.integrations.contains { $0.id == "pendant" && $0.isSwitchedOn && $0.isPendantPaired }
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
                    openSetup: integration.menuSetupPage.map { page in { showSetup(supervisor, page, nil) } },
                    openDiskAccess: {
                        showSetup(supervisor, SetupStep.permissions.rawValue, .fullDiskAccess)
                    }
                )
            }
        }
    }

    private var actions: some View {
        VStack(alignment: .leading, spacing: Brand.Spacing.none) {
            Button("Open Life", action: openLife)
                .buttonStyle(.plain)
                .menuRow()
            if supervisor.info?.started == true {
                Button("Computer overview…") {
                    OverviewWindow.show(supervisor: supervisor)
                }
                .buttonStyle(.plain)
                .menuRow()
            }
            if supervisor.info?.showExportRecordings == true {
                Menu("Voice") {
                    Button("Export recordings…") { Task { await exportRecordings() } }
                }
                .menuStyle(.borderlessButton)
                .fixedSize()
                .menuRow()
            }
            setupButton("AI accounts…", step: .agents)
            setupButton("Set up Life…", step: nil)
            if supervisor.info?.started == true {
                Button("Add a computer…") {
                    OverviewWindow.show(supervisor: supervisor, openPanel: "satellite")
                }
                .buttonStyle(.plain)
                .menuRow()
            }
            if supervisor.info?.moveUnfinished == true {
                Button("Finish setup…") {
                    SetupWindow.show(supervisor: supervisor, step: SetupStep.move.rawValue, moveMode: .restored)
                }
                .buttonStyle(.plain)
                .menuRow()
            }
            if supervisor.info?.started == true || supervisor.info?.moveParked == true {
                setupButton(
                    supervisor.info?.moveParked == true ? "Life is ready to move…" : "Move to another computer…",
                    step: .move
                )
            } else {
                Button("Move Life here…") {
                    SetupWindow.show(supervisor: supervisor, step: SetupStep.move.rawValue, moveMode: .arrive)
                }
                .buttonStyle(.plain)
                .menuRow()
            }
            setupButton("Pair an app…", step: .pair)
            if supervisor.info?.started == true {
                setupButton("Screen and remote control…", step: .computerScreen)
                setupButton("Keep Mac awake…", step: .power)
                setupButton("Unlock from phone…", step: .unlock)
            }
            if supervisor.info?.started == true, showsTeachVoice {
                setupButton("Teach Life your voice…", step: .voice)
            }
            updateAction
            diagnosticsAndQuitActions
        }
        .font(Brand.sans(Brand.TextSize.line, Brand.Weight.semibold))
    }

    @ViewBuilder
    private var diagnosticsAndQuitActions: some View {
        Button("Save diagnostics") { exportDiagnostics() }
            .buttonStyle(.plain)
            .menuRow()
        if didDiagnosticsFail {
            Text("Life couldn’t save diagnostics.")
                .font(Brand.sans(Brand.FontSize.small))
                .foregroundStyle(Brand.flag)
                .menuRow()
        }
        Button("Quit Life", action: quit)
            .buttonStyle(.plain)
            .menuRow()
    }

    private func exportDiagnostics() {
        let summary: DiagnosticsExport.Summary = supervisor.diagnosticsSummary(
            currentStep: SetupWindow.currentStep
        )
        switch DiagnosticsExport.export(
            summary: summary, events: SetupWindow.recentDiagnosticsEvents
        ) {
        case .success(let url):
            NSWorkspace.shared.activateFileViewerSelecting([url])
            didDiagnosticsFail = false
        case .failure:
            didDiagnosticsFail = true
        }
    }

    private func setupButton(_ title: String, step: SetupStep?) -> some View {
        Button(title) { SetupWindow.show(supervisor: supervisor, step: step?.rawValue) }
            .buttonStyle(.plain)
            .menuRow()
    }

    /// The owner chooses where his recordings go, in the Mac's own panel.
    private func exportRecordings() async {
        let panel = NSSavePanel()
        panel.nameFieldStringValue = "Voice export \(Date().formatted(.iso8601.year().month().day()))"
        panel.canCreateDirectories = true
        guard panel.runModal() == .OK, let folder = panel.url else { return }
        await supervisor.perform(.voiceExport) { await Helper.run(["voice", "export", folder.path]).code }
        await supervisor.refreshIntegrations()
    }

    private func refreshOnOpen() async {
        guard supervisor.currentRole == .host else { return }
        supervisor.checkHeartbeat()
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
