import AppKit
import LifeAppCore
import LifeAppWire
import SwiftUI

/// Move Life between computers (`docs/design/2026-12-25-move-life`):
/// - Combined filling L-and-computers visual + ticking stage list driven by real helper progress (Pick #2 A+B)
/// - Calm resting state with live iCloud Drive upload status when applicable
/// - Manual recovery key entry and an attempt to fill it from iCloud Keychain
/// - After it, one list of what is left to reconnect, read as it stands (the owner, 28 Dec 2026)
struct MoveStep: View {
    let setup: Setup
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var isTryingKeychain = false
    @State private var icloudUploadState: ICloudUploadState?

    private enum ICloudUploadState: Equatable {
        case syncing
        case synced
    }

    private var leaveStages: [String] { setup.catalog?.moveStages?.leave ?? [] }
    private var arriveStages: [String] { setup.catalog?.moveStages?.arrive ?? [] }

    private var effectiveMode: MoveMode { setup.effectiveMoveMode }

    private var selectedSource: MoveSource? {
        let folder = setup.moveFolder.trimmed
        guard !folder.isEmpty else { return setup.moveSources.first }
        return setup.moveSources.first { $0.folder == folder }
    }

    private var isSelectedActiveElsewhere: Bool {
        setup.moveErrorCode == "active_elsewhere" || selectedSource?.isActiveElsewhere == true
    }

    var body: some View {
        Group {
            switch effectiveMode {
            case .resting: restingView
            case .choose: chooseView
            case .helper: SatelliteHelperView(setup: setup)
            case .leave: leaveView
            case .arrive: arriveView
            case .restored: restoredView
            }
        }
        .animation(reduceMotion ? .easeInOut(duration: 0.2) : .easeOut(duration: 0.36), value: effectiveMode)
    }

    // MARK: - Two-way choice for a Mac that already has a Life elsewhere

    private var chooseView: some View {
        SetupPage(setup: setup, answer: nil, act: {}) {
            Part(at: 0) { Mark() }
            Part(at: 1) { Question("You already have a Life") }
            Part(at: 2) {
                Lead("It can only live on one Mac. What should this one do?")
            }
            Part(at: 3) {
                HStack(spacing: Brand.Spacing.s) {
                    Button {
                        setup.openMove(mode: .helper)
                    } label: {
                        Tile {
                            VStack(alignment: .leading, spacing: 4) {
                                Text("Connect to your main Mac")
                                    .font(Brand.sans(Brand.TextSize.line, Brand.Weight.semibold))
                                Sentence("Send this Mac’s photos and screen words to your main Mac.")
                            }
                            .frame(maxWidth: .infinity, alignment: .leading)
                        }
                    }
                    .buttonStyle(.plain)
                    Button {
                        setup.openMove(mode: .arrive)
                    } label: {
                        Tile {
                            VStack(alignment: .leading, spacing: 4) {
                                Text("Move Life here")
                                    .font(Brand.sans(Brand.TextSize.line, Brand.Weight.semibold))
                                Sentence("Restore your Life from backup so it lives on this Mac instead.")
                            }
                            .frame(maxWidth: .infinity, alignment: .leading)
                        }
                    }
                    .buttonStyle(.plain)
                }
            }
            Part(at: 4) {
                QuietChip(words: "Back") {
                    setup.leaveMoveArrive()
                }
            }
        }
    }

    // MARK: - Resting view (source Mac parked)

    private var restingSource: MoveSource? {
        guard let repo = setup.backupRepository, !repo.isEmpty else { return nil }
        return setup.moveSources.first { $0.repository == repo }
    }

    private var hasMovedElsewhere: Bool { restingSource?.isActiveElsewhere == true }

    private var restingView: some View {
        let moved = hasMovedElsewhere
        let here = restingSource?.isActiveHere == true
        return SetupPage(setup: setup, answer: nil, act: {}) {
            Part(at: 0) { Mark() }
            Part(at: 1) {
                Question(here ? "Life is resting on this Mac" : moved ? "Your Life has moved" : "Life is ready to move")
            }
            Part(at: 2) {
                Lead(
                    here
                        ? "If your move was interrupted, choose Move Life back here to try again."
                        : moved
                            ? "It’s on your other computer now. There’s nothing left to do here."
                            : "This Mac is resting so your Life never runs in two places at once. Open Life on your other computer to pick up right where you left off."
                )
            }
            Part(at: 3) { MovePictureView(isLeaving: true, progress: 1.0) }
            if !moved, !here, let uploadState = icloudUploadState {
                Part(at: 4) {
                    Tile {
                        HStack(spacing: Brand.Spacing.s) {
                            if uploadState == .syncing {
                                Spinner()
                                Sentence("Syncing to iCloud Drive…")
                            } else {
                                Image(systemName: "checkmark")
                                    .foregroundStyle(Brand.ok)
                                    .accessibilityHidden(true)
                                Sentence("Synced and ready on your new Mac")
                            }
                        }
                    }
                }
            }
            if moved {
                Part(at: 4) {
                    Tile {
                        VStack(alignment: .leading, spacing: Brand.Spacing.s) {
                            Text("Still working on this Mac?")
                                .font(Brand.sans(Brand.TextSize.line, Brand.Weight.semibold))
                                .foregroundStyle(Brand.fg)
                            Sentence("It can send its photos and screen words to your main Mac.")
                            Chip(words: "Connect to your main Mac", small: true) {
                                setup.openMove(mode: .helper)
                            }
                            .disabled(setup.moveBusy != nil)
                        }
                    }
                }
                Part(at: 5) {
                    QuietChip(words: "Move Life back here") {
                        setup.openMove(mode: .arrive)
                    }
                    .disabled(setup.moveBusy != nil)
                }
            } else {
                Part(at: 5) {
                    VStack(spacing: Brand.Spacing.s) {
                        let resume = setup.moveBusy == .resuming ? "Resuming…" : "Resume on this Mac"
                        let retry = "Move Life back here"
                        Chip(words: here ? retry : resume) {
                            if here { setup.openMove(mode: .arrive) } else { Task { await setup.resumeMove() } }
                        }
                        HStack(spacing: Brand.Spacing.s) {
                            QuietChip(words: "Connect to your main Mac") {
                                setup.openMove(mode: .helper)
                            }
                            QuietChip(words: here ? resume : retry) {
                                if here { Task { await setup.resumeMove() } } else { setup.openMove(mode: .arrive) }
                            }
                        }
                    }
                    .disabled(setup.moveBusy != nil)
                }
            }
            if let error = setup.moveError {
                Text(error).font(Brand.sans(Brand.TextSize.line)).foregroundStyle(Brand.flag)
            }
        }
        .task(id: setup.backupRepository ?? "") {
            async let icloud: Void = pollICloudUploadIfApplicable(repository: setup.backupRepository)
            async let lease: Void = pollMovedElsewhere(repository: setup.backupRepository)
            _ = await (icloud, lease)
        }
    }

    private func pollMovedElsewhere(repository: String?) async {
        guard let repository, !repository.isEmpty else { return }
        while !Task.isCancelled && !hasMovedElsewhere {
            await setup.discoverMoveSources(extraFolder: repository, silent: true)
            if hasMovedElsewhere { return }
            guard await Setup.wait(Setup.PollInterval.moveStatus) else { return }
        }
    }

    // MARK: - Leave view (prepare this Mac to move)

    private var leaveView: some View {
        let hasBackup = setup.backupRepository != nil || setup.hasBackup
        return SetupPage(
            setup: setup,
            answer: hasBackup
                ? (setup.moveBusy == .preparing ? "Saving and resting…" : "Prepare to move")
                : "Set up backup",
            isAnswerOn: setup.moveBusy == nil,
            act: {
                if hasBackup {
                    Task { await setup.prepareMove() }
                } else {
                    setup.jump(to: .backup)
                }
            }
        ) {
            Part(at: 0) { Mark() }
            Part(at: 1) { Question(hasBackup ? "Move to another computer" : "Set up a backup first") }
            Part(at: 2) {
                Lead(
                    hasBackup
                        ? "Life will save a fresh encrypted backup of your memory, archive and voice recordings, then rest on this Mac."
                        : "Moving Life between computers uses your encrypted backup so both computers never need to be on at the same time."
                )
            }
            if hasBackup {
                let pct =
                    setup.moveBusy == .preparing
                    ? progressFraction(stage: setup.moveStage, count: leaveStages.count)
                    : 0.0
                Part(at: 3) { MovePictureView(isLeaving: true, progress: pct) }
                if setup.moveBusy == .preparing {
                    Part(at: 4) {
                        MoveStageListView(
                            stages: leaveStages,
                            current: setup.moveStage,
                            detail: setup.moveStageDetail
                        )
                    }
                } else {
                    Part(at: 4) {
                        Tile {
                            Sentence(
                                "Messages deleted for everyone while Life is resting can’t be kept, so open Life on your new computer soon after."
                            )
                            Sentence(
                                "Connected Lives, saved logins and bridges, and your Unlock password stay on this Mac. You can set them up again on your new computer."
                            )
                        }
                    }
                }
            }
            if let error = setup.moveError {
                Text(error).font(Brand.sans(Brand.TextSize.line)).foregroundStyle(Brand.flag)
            }
        }
    }

    // MARK: - Arrive view (restore on new Mac or return to parked Mac)

    private var arriveView: some View {
        let isRestoring = setup.moveBusy == .restoring
        let isIdle = setup.moveBusy == nil
        let canRestore = !setup.moveFolder.trimmed.isEmpty && !setup.moveKey.trimmed.isEmpty && isIdle
        let pollKey = "\(setup.moveFolder.trimmed)|\(isSelectedActiveElsewhere)|\(isIdle)"
        return SetupPage(
            setup: setup,
            answer: isRestoring ? "Moving your Life…" : "Move Life here",
            isAnswerOn: canRestore,
            act: { Task { _ = await setup.restoreMove() } }
        ) {
            Part(at: 0) { Mark() }
            Part(at: 1) { Question("Move your Life here") }
            Part(at: 2) {
                Lead(
                    "Life restores your memory, archive and recordings on this Mac. Choose the newest verified backup that includes your changes. Items you removed after that backup can return."
                )
            }
            if isRestoring {
                let pct = progressFraction(stage: setup.moveStage, count: arriveStages.count)
                Part(at: 3) { MovePictureView(isLeaving: false, progress: pct) }
                Part(at: 4) {
                    MoveStageListView(
                        stages: arriveStages,
                        current: setup.moveStage,
                        detail: setup.moveStageDetail
                    )
                }
            } else {
                Part(at: 3) { sourcesSection }
                if isSelectedActiveElsewhere {
                    Part(at: 4) { activeElsewhereCallout }
                }
                Part(at: 5) { unlockSection }
                PrivacyLine(
                    "Connected Lives, saved logins and bridges, and your Unlock password stay on your old computer. You can set them up again here."
                )
                if setup.moveErrorCode != "active_elsewhere", let error = setup.moveError {
                    Text(error).font(Brand.sans(Brand.TextSize.line)).foregroundStyle(Brand.flag)
                }
            }
        }
        .task {
            if !setup.moveSourcesLoaded {
                await setup.discoverMoveSources()
            }
            await trySyncedKeychainUnlockIfReady()
        }
        .task(id: pollKey) {
            guard isSelectedActiveElsewhere, isIdle else { return }
            while !Task.isCancelled, setup.moveBusy == nil, isSelectedActiveElsewhere {
                guard await Setup.wait(Setup.PollInterval.moveStatus) else { return }
                guard !Task.isCancelled, setup.moveBusy == nil else { return }
                await setup.discoverMoveSources(extraFolder: setup.moveFolder, silent: true)
            }
        }
    }

    // MARK: - Post-restore summary view

    private var restoredView: some View {
        SetupPage(
            setup: setup,
            answer: setup.isMoveDone ? "Done" : "Finish later",
            isAnswerOn: true,
            act: { Task { await setup.leaveMoveList() } }
        ) {
            Part(at: 0) { Mark() }
            Part(at: 1) { Question("Your Life is here") }
            if let summary = setup.moveSummary, let lines = setup.moveLines {
                Part(at: 2) { Lead(Self.lead(summary.brought, lines, isDone: setup.isMoveDone)) }
                if !lines.isEmpty {
                    Part(at: 3) {
                        Tile { ForEach(lines) { line in moveRow(line) } }
                    }
                }
            } else {
                Part(at: 2) {
                    HStack(spacing: Brand.Spacing.s) {
                        Spinner()
                        Sentence("Checking what is left to reconnect…")
                    }
                }
            }
            if selectedSource?.activeHost?.state == "parked",
                selectedSource?.activeHost?.platform == "darwin"
            {
                Part(at: 5) {
                    Tile {
                        VStack(alignment: .leading, spacing: Brand.Spacing.s) {
                            Text("Still working on your old Mac?")
                                .font(Brand.sans(Brand.TextSize.line, Brand.Weight.semibold))
                                .foregroundStyle(Brand.fg)
                            Sentence("It can keep sending its photos and screen words here.")
                            Chip(words: "Add a computer", small: true) {
                                OverviewWindow.show(supervisor: setup.supervisor, openPanel: "satellite")
                            }
                        }
                    }
                }
            }
        }
    }

    static func lead(_ brought: String, _ lines: [MoveLine], isDone: Bool) -> String {
        guard !lines.isEmpty else { return brought }
        if isDone {
            let isAllHere = lines.allSatisfy { $0.state == .done }
            return "\(brought) \(isAllHere ? "Everything is reconnected." : "What’s left is up to you.")"
        }
        let count = NumberFormatter.localizedString(from: NSNumber(value: lines.count), number: .spellOut)
        return
            "\(brought) \(count.prefix(1).uppercased() + count.dropFirst()) \(lines.count == 1 ? "thing" : "things") to reconnect."
    }

    private func moveRow(_ line: MoveLine) -> some View {
        HStack(spacing: Brand.Spacing.m) {
            VStack(alignment: .leading, spacing: Brand.Spacing.optical) {
                Text(line.name)
                    .font(Brand.sans(Brand.TextSize.body, Brand.Weight.semibold))
                    .foregroundStyle(Brand.fg)
                if let detail = Self.detail(line) {
                    Text(detail)
                        .font(Brand.sans(Brand.TextSize.line))
                        .foregroundStyle(line.state == .failed ? Brand.flag : Brand.muted)
                }
            }
            Spacer(minLength: Brand.Spacing.s)
            if line.state == .done {
                Image(systemName: "checkmark")
                    .foregroundStyle(Brand.ok)
                    .accessibilityLabel("Reconnected")
            } else if let act = line.act {
                Chip(words: act, small: true) { setup.openMoveLine(line) }
                    .accessibilityLabel("\(act), \(line.name)")
            }
        }
        .frame(minHeight: Brand.Size.controlHeight)
        .accessibilityElement(children: .contain)
    }

    static func detail(_ line: MoveLine) -> String? {
        switch line.state {
        case .done: nil
        case .failed: "It didn’t come over"
        case .unknown where line.act == nil && line.isOptional == true:
            "Life can’t tell. If you used them: Settings on your phone, Terminal for plugin keys"
        case .unknown: "Life can’t tell yet"
        // A plugin's keys have no page: only its owner's own command sets them (`docs/use/plugins.md`).
        case .todo where line.id == "plugins": "Add their keys again in Terminal"
        case .todo: line.act == nil ? "In Settings on your phone" : nil
        }
    }

    private var activeElsewhereCallout: some View {
        Tile {
            VStack(alignment: .leading, spacing: Brand.Spacing.s) {
                Text("Still running on another computer")
                    .font(Brand.sans(Brand.TextSize.line, Brand.Weight.semibold))
                    .foregroundStyle(Brand.fg)
                Sentence(
                    "On your old computer, open the Life menu, choose Move to another computer…, then click Prepare to move. This screen updates automatically once it finishes."
                )
                HStack(spacing: Brand.Spacing.s) {
                    Chip(words: setup.moveBusy == .discovering ? "Checking…" : "Check again", small: true) {
                        Task { await setup.discoverMoveSources(extraFolder: setup.moveFolder) }
                    }
                    .disabled(setup.moveBusy != nil)
                    QuietChip(words: "My old computer is gone") {
                        Task { _ = await setup.restoreMove(takeover: true) }
                    }
                    .disabled(setup.moveKey.trimmed.isEmpty || setup.moveBusy != nil)
                }
            }
        }
    }

    private static func sourceSubtitle(for source: MoveSource) -> String {
        switch source.activeHost?.state {
        case "active": source.isActiveHere == true ? "On this Mac" : "Still running on another computer"
        case "parked": "Ready to move (parked)"
        default: "Encrypted Life backup"
        }
    }

    private func progressFraction(stage: Int, count: Int) -> Double {
        if stage <= 0 || count <= 0 { return 0.08 }
        return min(1.0, Double(stage) / Double(count))
    }

    @ViewBuilder
    private var sourcesSection: some View {
        if setup.moveSources.isEmpty {
            Tile {
                Sentence(
                    "No Life backup was found in iCloud Drive, Google Drive or OneDrive yet. Moving requires an encrypted backup: set one up on your old computer, wait for it to sync, or choose its folder below."
                )
                HStack(spacing: Brand.Spacing.s) {
                    Chip(words: "Choose folder…", small: true) { pickFolder() }
                    QuietChip(words: setup.moveBusy == .discovering ? "Checking…" : "Check again") {
                        Task { await setup.discoverMoveSources(extraFolder: setup.moveFolder) }
                    }
                    .disabled(setup.moveBusy == .discovering)
                }
            }
        } else {
            VStack(alignment: .leading, spacing: Brand.Spacing.s) {
                ForEach(setup.moveSources) { source in
                    let isSelected = setup.moveFolder == source.folder
                    Button {
                        setup.moveFolder = source.folder
                    } label: {
                        Tile {
                            HStack {
                                VStack(alignment: .leading, spacing: 4) {
                                    Text(source.name)
                                        .font(Brand.sans(Brand.TextSize.line, Brand.Weight.semibold))
                                        .foregroundStyle(Brand.fg)
                                    Text(Self.sourceSubtitle(for: source))
                                        .font(Brand.sans(Brand.FontSize.small))
                                        .foregroundStyle(
                                            source.activeHost?.state == "parked" ? Brand.ok : Brand.muted
                                        )
                                }
                                Spacer()
                                if isSelected {
                                    Image(systemName: "checkmark")
                                        .foregroundStyle(Brand.ok)
                                        .accessibilityHidden(true)
                                }
                            }
                        }
                    }
                    .buttonStyle(.plain)
                }
                HStack(spacing: Brand.Spacing.s) {
                    QuietChip(words: "Choose another folder…") { pickFolder() }
                    QuietChip(words: setup.moveBusy == .discovering ? "Checking…" : "Check again") {
                        Task { await setup.discoverMoveSources(extraFolder: setup.moveFolder) }
                    }
                    .disabled(setup.moveBusy == .discovering)
                }
            }
        }
    }

    private var unlockSection: some View {
        Tile {
            VStack(alignment: .leading, spacing: Brand.Spacing.s) {
                Text("Recovery key")
                    .font(Brand.sans(Brand.FontSize.small))
                    .foregroundStyle(Brand.muted)
                SecureField(
                    "Paste your backup recovery key",
                    text: Binding(
                        get: { setup.moveKey },
                        set: { setup.moveKey = $0 }
                    )
                )
                .textFieldStyle(.plain)
                .font(Brand.sans(Brand.TextSize.line))
                if isTryingKeychain {
                    HStack(spacing: Brand.Spacing.s) {
                        Spinner()
                        Sentence("Checking iCloud Keychain…")
                    }
                } else {
                    QuietChip(words: "Use key from iCloud Keychain") {
                        Task { await trySyncedKeychainUnlockIfReady(force: true) }
                    }
                }
                if let notice = setup.moveKeychainNotice {
                    Text(notice)
                        .font(Brand.sans(Brand.FontSize.small))
                        .foregroundStyle(Brand.muted)
                        .fixedSize(horizontal: false, vertical: true)
                }
            }
        }
    }

    private func pickFolder() {
        let panel = NSOpenPanel()
        panel.canChooseFiles = false
        panel.canChooseDirectories = true
        panel.allowsMultipleSelection = false
        panel.prompt = "Choose"
        if panel.runModal() == .OK, let url = panel.url {
            setup.moveFolder = url.path
            Task { await setup.discoverMoveSources(extraFolder: url.path) }
        }
    }

    private func trySyncedKeychainUnlockIfReady(force: Bool = false) async {
        guard !isTryingKeychain else { return }
        guard force || (setup.moveKey.trimmed.isEmpty && !setup.moveFolder.trimmed.isEmpty) else { return }
        isTryingKeychain = true
        defer { isTryingKeychain = false }
        let keys = Keychain.readSyncedBackupKeys()
        if let first = keys.first, !first.isEmpty {
            setup.moveKey = first
            setup.moveKeychainNotice = nil
        } else if force {
            setup.moveKeychainNotice =
                "Life couldn’t get a backup key from iCloud Keychain. Paste your recovery key above."
        }
    }

    private func pollICloudUploadIfApplicable(repository: String?) async {
        guard let repository,
            repository.contains("Mobile Documents") || repository.contains("com~apple~CloudDocs")
        else {
            icloudUploadState = nil
            return
        }
        while !Task.isCancelled {
            let pending = await Self.checkICloudBackupPendingUploads()
            guard let pending else {
                icloudUploadState = nil
                return
            }
            icloudUploadState = pending ? .syncing : .synced
            if !pending { return }
            guard await Setup.wait(Setup.PollInterval.icloudUpload) else { return }
        }
    }

    /// Bounded `brctl status` check (<= 3 s) for pending uploads under `Life backup`.
    /// Returns `nil` if `brctl` is unavailable, fails, or times out so UI gracefully omits the row.
    private static func checkICloudBackupPendingUploads() async -> Bool? {
        let ran = await Helper.runCancellable(
            executable: URL(filePath: "/usr/bin/brctl"), ["status"],
            environment: Helper.toolEnvironment, timeout: .seconds(3))
        guard ran.code == 0 else { return nil }
        for rawLine in ran.out.split(whereSeparator: \.isNewline) {
            let lower = rawLine.lowercased()
            if lower.contains("life backup"),
                lower.contains("upload") || lower.contains("needs-upload") || lower.contains("waiting")
            {
                return true
            }
        }
        return false
    }
}

/// Filling L + two-computers picture (Pick #2 A+B).
private struct MovePictureView: View {
    let isLeaving: Bool
    let progress: Double
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    private static let barHeight: CGFloat = 4
    private static let boxWidth: CGFloat = 64
    private static let boxHeight: CGFloat = 42

    var body: some View {
        Tile {
            HStack(spacing: 14) {
                computerBox(label: isLeaving ? "This Mac" : "Other computer", solid: isLeaving && progress < 1.0)
                VStack(spacing: 6) {
                    GeometryReader { geo in
                        ZStack(alignment: .leading) {
                            Capsule().fill(Brand.fg.opacity(0.14))
                            Capsule()
                                .fill(Brand.fg)
                                .frame(width: max(0, geo.size.width * min(1, max(0, progress))))
                                .animation(
                                    reduceMotion
                                        ? .easeInOut(duration: 0.2) : .timingCurve(0.45, 0, 0.15, 1, duration: 0.85),
                                    value: progress
                                )
                        }
                    }
                    .frame(height: Self.barHeight)
                    Text("Backup")
                        .font(Brand.sans(Brand.FontSize.small))
                        .foregroundStyle(Brand.muted)
                }
                computerBox(
                    label: isLeaving ? "New computer" : "This Mac",
                    solid: !isLeaving && progress >= 1.0,
                    fillingOpacity: progress > 0 ? 0.3 + progress * 0.7 : 0
                )
            }
            .padding(.vertical, 6)
        }
    }

    private func computerBox(label: String, solid: Bool, fillingOpacity: Double = 0) -> some View {
        VStack(spacing: 6) {
            ZStack {
                RoundedRectangle(cornerRadius: 8)
                    .fill(Brand.bg)
                    .frame(width: Self.boxWidth, height: Self.boxHeight)
                if solid || fillingOpacity > 0 {
                    Text("L")
                        .font(Brand.sans(18, Brand.Weight.semibold))
                        .foregroundStyle(Brand.fg.opacity(solid ? 1.0 : fillingOpacity))
                        .scaleEffect(solid ? 1.06 : 1.0)
                }
            }
            Text(label)
                .font(Brand.sans(Brand.FontSize.small))
                .foregroundStyle(Brand.muted)
        }
        .frame(width: 96)
    }
}

/// One row rendered in `MoveStageListView`.
struct MoveStageRow: Equatable {
    enum State: Equatable { case done, current, waiting }
    let label: String
    let state: State
    let detail: String?
}

/// Ticking stage checklist rendered beneath `MovePictureView` (Pick #2 A+B).
/// If stages are missing or `current` is past the end, a non-empty `detail` still renders so the screen never goes blank.
struct MoveStageListView: View {
    let stages: [String]
    let current: Int
    var detail: String?
    private static let dotSize: CGFloat = 6

    static func rows(stages: [String], current: Int, detail: String?) -> [MoveStageRow] {
        let trimmed = detail?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        var list: [MoveStageRow] = stages.enumerated().map { idx, label in
            let state: MoveStageRow.State = idx < current ? .done : idx == current ? .current : .waiting
            let extra = (state == .current && !trimmed.isEmpty && trimmed != label) ? trimmed : nil
            return MoveStageRow(label: label, state: state, detail: extra)
        }
        if (stages.isEmpty || current >= stages.count) && !trimmed.isEmpty {
            list.append(MoveStageRow(label: trimmed, state: .current, detail: nil))
        }
        return list
    }

    var body: some View {
        let items = Self.rows(stages: stages, current: current, detail: detail)
        if !items.isEmpty {
            Tile {
                VStack(alignment: .leading, spacing: 8) {
                    ForEach(Array(items.enumerated()), id: \.offset) { _, row in
                        VStack(alignment: .leading, spacing: 2) {
                            HStack(spacing: 10) {
                                switch row.state {
                                case .done:
                                    Image(systemName: "checkmark")
                                        .foregroundStyle(Brand.ok)
                                        .frame(width: 16)
                                        .accessibilityHidden(true)
                                case .current:
                                    Spinner().frame(width: 16)
                                case .waiting:
                                    Circle()
                                        .fill(Brand.fg.opacity(0.25))
                                        .frame(width: Self.dotSize, height: Self.dotSize)
                                        .frame(width: 16)
                                }
                                Text(row.label)
                                    .font(Brand.sans(Brand.TextSize.line))
                                    .foregroundStyle(row.state == .waiting ? Brand.muted : Brand.fg)
                            }
                            if let extra = row.detail {
                                Text(extra)
                                    .font(Brand.sans(Brand.FontSize.small))
                                    .foregroundStyle(Brand.muted)
                                    .padding(.leading, 26)
                            }
                        }
                    }
                }
            }
        }
    }
}
