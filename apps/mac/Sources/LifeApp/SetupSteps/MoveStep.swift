import AppKit
import LifeAppCore
import LifeAppWire
import SwiftUI

/// Move Life between computers (`docs/design/2026-12-25-move-life`):
/// - Combined filling L-and-computers visual + ticking stage list (Pick #2 A+B)
/// - Calm resting state with no primary button
/// - iCloud Keychain auto-unlock on Mac with recovery-key fallback
/// - Hands off into existing onboarding pages after restore, skipping restored steps (Pick #3 B)
struct MoveStep: View {
    let setup: Setup
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var isTryingKeychain = false

    private static let leaveStages = [
        "Checking your backup",
        "Saving memory and archive",
        "Saving voice recordings",
        "Ready to move",
    ]

    private static let arriveStages = [
        "Unlocking your backup",
        "Restoring memory and archive",
        "Restoring voice recordings",
        "Finishing up on this Mac",
    ]

    private var effectiveMode: MoveMode {
        if setup.moveMode == .arrive { return .arrive }
        if setup.supervisor.info?.moveParked == true { return .resting }
        if let explicit = setup.moveMode, explicit != .resting { return explicit }
        return setup.supervisor.info?.started == true ? .leave : .arrive
    }

    var body: some View {
        Group {
            switch effectiveMode {
            case .resting: restingView
            case .leave: leaveView
            case .arrive: arriveView
            }
        }
        .animation(reduceMotion ? .easeInOut(duration: 0.2) : .easeOut(duration: 0.36), value: effectiveMode)
    }

    // MARK: - Resting view (source Mac parked)

    private var restingView: some View {
        SetupPage(setup: setup, answer: nil, act: {}) {
            Part(at: 0) { Mark() }
            Part(at: 1) { Question("Life is ready to move") }
            Part(at: 2) {
                Lead(
                    "This Mac is resting so your Life never runs in two places at once. Open Life on your other computer to pick up right where you left off."
                )
            }
            Part(at: 3) { MovePictureView(isLeaving: true, progress: 1.0) }
            Part(at: 4) {
                HStack(spacing: Brand.Spacing.s) {
                    QuietChip(words: setup.moveBusy == .resuming ? "Resuming…" : "Resume on this Mac") {
                        Task { await setup.resumeMove() }
                    }
                    .disabled(setup.moveBusy != nil)
                    QuietChip(words: "Move Life back here") {
                        setup.openMove(mode: .arrive)
                    }
                    .disabled(setup.moveBusy != nil)
                }
            }
            if let error = setup.moveError {
                Text(error).font(Brand.sans(Brand.TextSize.line)).foregroundStyle(Brand.flag)
            }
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
                let pct = setup.moveBusy == .preparing ? min(0.9, 0.2 + Double(setup.moveStage) * 0.25) : 0.0
                Part(at: 3) { MovePictureView(isLeaving: true, progress: pct) }
                if setup.moveBusy == .preparing {
                    Part(at: 4) { MoveStageListView(stages: Self.leaveStages, current: setup.moveStage) }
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
        let canRestore = !setup.moveFolder.trimmed.isEmpty && !setup.moveKey.trimmed.isEmpty && setup.moveBusy == nil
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
                    "Life brings back your memory, archive and voice recordings from your encrypted backup, then walks you through only what belongs to this Mac."
                )
            }
            if isRestoring {
                let pct = min(0.95, 0.25 + Double(setup.moveStage) * 0.25)
                Part(at: 3) { MovePictureView(isLeaving: false, progress: pct) }
                Part(at: 4) { MoveStageListView(stages: Self.arriveStages, current: setup.moveStage) }
            } else {
                if setup.supervisor.info?.moveParked == true {
                    QuietChip(words: "Back to resting screen") {
                        setup.moveMode = .resting
                    }
                }
                Part(at: 3) { sourcesSection }
                Part(at: 4) { unlockSection }
                PrivacyLine(
                    "Connected Lives, saved logins and bridges, and your Unlock password stay on your old computer. You can set them up again here."
                )
                if setup.moveErrorCode == "active_elsewhere" {
                    Tile {
                        Sentence(
                            "Your Life is still marked active on another computer. Save and rest it there first, or take over here if that computer is gone."
                        )
                        HStack(spacing: Brand.Spacing.s) {
                            Chip(words: "Check again", small: true) {
                                Task { await setup.discoverMoveSources(extraFolder: setup.moveFolder) }
                            }
                            QuietChip(words: "My old computer is gone") {
                                Task { _ = await setup.restoreMove(takeover: true) }
                            }
                        }
                    }
                } else if let error = setup.moveError {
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
                                    Text(
                                        source.activeHost?.state == "active"
                                            ? "Still running on another computer"
                                            : "Encrypted Life backup"
                                    )
                                    .font(Brand.sans(Brand.FontSize.small))
                                    .foregroundStyle(Brand.muted)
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
                QuietChip(words: "Choose another folder…") { pickFolder() }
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
                "No Life backup key was found in iCloud Keychain. Paste your recovery key above, or check that iCloud Keychain is turned on in System Settings."
        }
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

/// Ticking stage checklist rendered beneath `MovePictureView` (Pick #2 A+B).
private struct MoveStageListView: View {
    let stages: [String]
    let current: Int
    private static let dotSize: CGFloat = 6

    var body: some View {
        Tile {
            VStack(alignment: .leading, spacing: 8) {
                ForEach(Array(stages.enumerated()), id: \.offset) { idx, label in
                    HStack(spacing: 10) {
                        if idx < current {
                            Image(systemName: "checkmark")
                                .foregroundStyle(Brand.ok)
                                .frame(width: 16)
                                .accessibilityHidden(true)
                        } else if idx == current {
                            Spinner().frame(width: 16)
                        } else {
                            Circle()
                                .fill(Brand.fg.opacity(0.25))
                                .frame(width: Self.dotSize, height: Self.dotSize)
                                .frame(width: 16)
                        }
                        Text(label)
                            .font(Brand.sans(Brand.TextSize.line))
                            .foregroundStyle(idx <= current ? Brand.fg : Brand.muted)
                    }
                }
            }
        }
    }
}
