#if DEBUG
    import SwiftUI

    // Fictional fixtures from docs/design/2026-12-01-backup/states.js. No backup store is used.
    private struct BackupScene: Identifiable {
        enum Phase { case idle, working, ready, restored, scheduled, failed }
        enum Job { case create, restore, switchLibrary }
        enum Handoff { case share, picker, confirm }
        enum LastSwitch { case switched, first, failed, recovery }
        let id: String
        let label: String
        let phase: Phase
        var job: Job?
        var handoff: Handoff?
        var last: LastSwitch?
        var already = false
        var omitted = false
        var reason = ""

        static let all: [Self] = [
            .init(id: "idle", label: "01 · Backup turn", phase: .idle),
            .init(id: "creating", label: "02 · Creating a backup", phase: .working, job: .create),
            .init(id: "cancelled-create", label: "03 · Creation cancelled", phase: .idle),
            .init(id: "ready", label: "04 · Backup ready", phase: .ready, job: .create),
            .init(id: "share", label: "05 · iOS share handoff", phase: .ready, job: .create, handoff: .share),
            .init(id: "share-closed", label: "06 · Share sheet closed", phase: .ready, job: .create),
            .init(
                id: "create-no-library", label: "07 · Creation failed — library unavailable", phase: .failed,
                job: .create, reason: "The library is not open. Open Life again and try once the library is available."),
            .init(
                id: "create-space", label: "08 · Creation failed — storage full", phase: .failed, job: .create,
                reason: "There is not enough free space for the backup file. Free some space on this phone."),
            .init(id: "picker", label: "09 · iOS Files handoff", phase: .idle, handoff: .picker),
            .init(id: "picker-closed", label: "10 · Files picker cancelled", phase: .idle),
            .init(
                id: "picker-error", label: "11 · Files picker failed", phase: .failed, job: .restore,
                reason: "The selected folder could not be read. Check that it is available in Files."),
            .init(id: "restoring", label: "12 · Checking and restoring", phase: .working, job: .restore),
            .init(id: "cancelled-restore", label: "13 · Restore cancelled", phase: .idle),
            .init(id: "restored", label: "14 · Copy restored", phase: .restored, job: .restore),
            .init(id: "already", label: "15 · Already restored", phase: .restored, job: .restore, already: true),
            .init(
                id: "unsupported", label: "16 · Restored with omissions", phase: .restored, job: .restore, omitted: true
            ),
            .init(
                id: "invalid", label: "17 · Restore failed — invalid backup", phase: .failed, job: .restore,
                reason: "A file in this folder did not match its backup record. Choose an intact backup folder."),
            .init(
                id: "incompatible", label: "18 · Restore failed — newer format", phase: .failed, job: .restore,
                reason: "This backup was made with a newer version of Life. Update Life before restoring it."),
            .init(
                id: "not-backup", label: "19 · Restore failed — wrong folder", phase: .failed, job: .restore,
                reason: "This folder is not a Life backup. Unzip a full Life backup in Files and choose its folder."),
            .init(
                id: "confirm", label: "20 · Confirm library switch", phase: .restored, job: .restore, handoff: .confirm),
            .init(
                id: "confirm-cancelled", label: "21 · Switch confirmation cancelled", phase: .restored, job: .restore),
            .init(id: "preparing", label: "22 · Preparing the switch", phase: .working, job: .switchLibrary),
            .init(id: "cancelled-switch", label: "23 · Preparation cancelled", phase: .idle),
            .init(
                id: "prepare-error", label: "24 · Preparation failed", phase: .failed, job: .switchLibrary,
                reason: "Life could not prepare the restored library for the next launch."),
            .init(id: "scheduled", label: "25 · Switch scheduled", phase: .scheduled, job: .switchLibrary),
            .init(id: "switched", label: "26 · Switched on launch — previous kept", phase: .idle, last: .switched),
            .init(
                id: "switched-first", label: "27 · Switched on launch — no previous library", phase: .idle, last: .first
            ),
            .init(id: "switch-failed", label: "28 · Switch failed on launch", phase: .idle, last: .failed),
            .init(
                id: "switch-recovery", label: "29 · Switch failed — previous could not be put back", phase: .idle,
                last: .recovery),
        ]

        static func named(_ id: String) -> Self { all.first { $0.id == id } ?? all[0] }
    }

    @ViewBuilder func backupGallery(arguments: [String]) -> some View {
        BackupGallery(arguments: arguments)
    }

    private struct BackupGallery: View {
        enum Direction: String, CaseIterable {
            case a, b, c
            var title: String {
                switch self {
                case .a: "A · Next step"
                case .b: "B · The copy"
                case .c: "C · Two jobs"
                }
            }
        }

        @State private var direction: Direction
        @State private var scene: BackupScene
        @State private var isDark: Bool
        @State private var pending: Task<Void, Never>?
        private let isShot: Bool

        init(arguments: [String]) {
            _direction = State(initialValue: Direction(rawValue: arguments.first ?? "a") ?? .a)
            _scene = State(initialValue: .named(arguments.dropFirst().first ?? "idle"))
            _isDark = State(initialValue: arguments.dropFirst(2).first != "light")
            isShot = arguments.contains("shot")
        }

        private let contents =
            "Raw recordings, your library, edits waiting to sync and timeline. Playback audio is rebuilt. Upload history stays out."
        private let restoreHelp =
            "Unzip a Life backup in Files first. Life checks the folder and restores a copy without replacing your library."
        private let folder = "backup-7b2d6a1f3c4e5089"
        private let previous = "lifelog-previous-1796000400"

        var body: some View {
            VStack(spacing: Metrics.Spacing.l) {
                if !isShot { controls.padding(.horizontal, Metrics.gutter).padding(.top, Metrics.Spacing.s) }
                ZStack {
                    VStack(spacing: Metrics.Spacing.l) {
                        HStack {
                            Text("2").font(.bodyStrong).accessibilityLabel("Waiting on you: 2")
                                .frame(width: Metrics.tapTarget, height: Metrics.tapTarget).background(
                                    Palette.tint, in: .circle)
                            Spacer()
                            Circle().fill(Palette.fg).frame(width: Metrics.dot, height: Metrics.dot)
                                .accessibilityLabel("Pendant recording")
                                .frame(width: Metrics.tapTarget, height: Metrics.tapTarget).background(
                                    Palette.tint, in: .circle)
                        }
                        ScrollView {
                            VStack(alignment: .leading, spacing: Metrics.Spacing.l) {
                                Text("Backup").font(.line).foregroundStyle(Palette.muted)
                                lastSwitch
                                switch direction {
                                case .a: nextStep
                                case .b: copyFirst
                                case .c: twoJobs
                                }
                            }.frame(maxWidth: .infinity, alignment: .leading)
                        }.defaultScrollAnchor(.top).id("\(direction.rawValue)-\(scene.id)")
                        HStack {
                            bodyText("Ask Life", muted: true)
                            Spacer()
                            Glyph(.mic).frame(width: Metrics.tapTarget, height: Metrics.tapTarget)
                        }
                        .padding(.leading, Metrics.Spacing.l)
                        .background(Palette.tint, in: .rect(cornerRadius: Metrics.tapTarget))
                        .accessibilityLabel("Ask Life, preview only")
                    }
                    .padding(.horizontal, Metrics.gutter)
                    .padding(.vertical, Metrics.Spacing.s)
                    .allowsHitTesting(scene.handoff == nil)
                    .accessibilityHidden(scene.handoff != nil)
                    if let handoff = scene.handoff {
                        Palette.glass.ignoresSafeArea()
                        ScrollView { nativeHandoff(handoff) }
                            .defaultScrollAnchor(.center, for: .alignment)
                            .padding(.horizontal, Metrics.gutter)
                    }
                }
            }
            .foregroundStyle(Palette.fg)
            .background(Palette.bg.ignoresSafeArea())
            .preferredColorScheme(isDark ? .dark : .light)
            .onDisappear { pending?.cancel() }
        }

        private var controls: some View {
            VStack(spacing: Metrics.Spacing.s) {
                Picker("Direction", selection: $direction) {
                    ForEach(Direction.allCases, id: \.self) { Text($0.title).tag($0) }
                }.pickerStyle(.segmented)
                HStack {
                    Menu {
                        ForEach(BackupScene.all) { item in Button(item.label) { choose(item.id) } }
                    } label: {
                        HStack {
                            Text(scene.label).font(.bodyStrong)
                            Image(systemName: "chevron.down")
                        }.frame(minHeight: Metrics.tapTarget)
                    }
                    Spacer()
                    Button(isDark ? "Light" : "Dark") { isDark.toggle() }
                        .frame(minHeight: Metrics.tapTarget)
                }.font(.bodyStrong)
            }
        }

        private func bodyText(_ text: String, muted: Bool = false) -> some View {
            Text(text).font(.body15).foregroundStyle(muted ? Palette.muted : Palette.fg)
                .fixedSize(horizontal: false, vertical: true)
        }

        private func title(_ text: String, _ step: TypeStep = .rowTitle) -> some View {
            Text(text).font(step).fixedSize(horizontal: false, vertical: true).accessibilityAddTraits(.isHeader)
        }

        private func action(_ text: String, filled: Bool = false, disabled: Bool = false, run: @escaping () -> Void)
            -> some View
        {
            Button(text, action: run).buttonStyle(.pill(filled ? .filled : .quiet, size: .row)).disabled(disabled)
        }

        private func create(_ text: String = "Create backup", filled: Bool = false, disabled: Bool = false) -> some View
        {
            action(text, filled: filled, disabled: disabled) { work("creating", then: "ready") }
        }

        private func restore(_ text: String = "Restore backup", filled: Bool = false, disabled: Bool = false)
            -> some View
        {
            action(text, filled: filled, disabled: disabled) { scene.handoff = .picker }
        }

        private func choose(_ id: String, keepLast: Bool = false) {
            pending?.cancel()
            let last = scene.last
            scene = .named(id)
            if keepLast { scene.last = last }
        }

        private func work(_ id: String, then result: String) {
            choose(id, keepLast: true)
            pending = Task {
                try? await Task.sleep(for: .seconds(1.2))
                guard !Task.isCancelled else { return }
                choose(result, keepLast: true)
            }
        }

        private var headline: String {
            switch scene.phase {
            case .idle: "Back up this phone"
            case .ready: "Your backup is ready"
            case .working:
                switch scene.job {
                case .create: "Backing up your phone"
                case .restore: "Checking and restoring your backup"
                default: "Preparing the restored library"
                }
            case .restored: scene.already ? "This backup is already restored" : "Your backup is restored"
            case .scheduled: "Switch scheduled"
            case .failed:
                switch scene.job {
                case .create: "Couldn’t create a backup"
                case .restore: "Couldn’t restore the backup"
                default: "Couldn’t prepare the switch"
                }
            }
        }

        private func status(_ text: String, good: Bool = false) -> some View {
            HStack(spacing: Metrics.Spacing.xs) {
                if good { Glyph(.tick) }
                Text(text).font(.rowTitle)
            }.foregroundStyle(good ? Palette.ok : Palette.flag)
        }

        @ViewBuilder private var lastSwitch: some View {
            if let last = scene.last {
                VStack(alignment: .leading, spacing: Metrics.Spacing.m) {
                    switch last {
                    case .switched:
                        status("Using the restored library", good: true)
                        bodyText("The library it replaced is kept in \(previous).")
                    case .first:
                        status("Using the restored library", good: true)
                        bodyText("There was no previous library to keep.")
                    case .failed:
                        status("Couldn’t switch libraries")
                        bodyText(
                            "The restored folder is missing. Your current library is still in use. Restore an intact backup to try again."
                        )
                    case .recovery:
                        status("Couldn’t put your library back")
                        bodyText(
                            "The switch failed. Your previous library is kept in \(previous). It could not be moved back into place."
                        )
                    }
                }
            }
        }

        private func fact(_ name: String, _ value: String) -> some View {
            HStack(alignment: .firstTextBaseline) {
                bodyText(name, muted: true); Spacer(); Text(value).font(.bodyStrong)
            }
        }

        @ViewBuilder private var reportFacts: some View {
            if !scene.already { fact("Conversations", "84"); fact("Recorded pages", "1,250") }
        }

        private func marked(_ name: String, _ detail: String, icon: Glyph.Mark = .doc, prominent: Bool = false)
            -> some View
        {
            HStack(spacing: Metrics.Spacing.m) {
                Glyph(icon, size: Metrics.reactionMark)
                    .foregroundStyle(Palette.fg)
                    .frame(
                        width: prominent ? Metrics.askDisc : Metrics.tapTarget,
                        height: prominent ? Metrics.askDisc : Metrics.tapTarget
                    )
                    .background(Palette.tint, in: .circle)
                VStack(alignment: .leading, spacing: Metrics.Spacing.xs) {
                    title(name, prominent ? .header : .rowTitle)
                    if !detail.isEmpty { Text(detail).font(prominent ? .line : .body15).foregroundStyle(Palette.muted) }
                }
                Spacer(minLength: 0)
            }
        }

        private func tile<Content: View>(@ViewBuilder content: () -> Content) -> some View {
            VStack(alignment: .leading, spacing: Metrics.Spacing.m, content: content)
                .padding(Metrics.cardPadding)
                .frame(maxWidth: .infinity, alignment: .leading)
                .background(Palette.tile, in: .rect(cornerRadius: Metrics.Radius.block))
        }

        @ViewBuilder private var result: some View {
            switch scene.phase {
            case .idle: EmptyView()
            case .working:
                HStack(spacing: Metrics.Spacing.s) {
                    Spinner(size: .small)
                    bodyText(
                        scene.job == .create
                            ? "Making the ZIP file"
                            : scene.job == .restore ? "Checking the selected folder" : "Readying the restored copy",
                        muted: true)
                }
                bodyText(
                    scene.job == .create
                        ? "Your recordings and library remain in place."
                        : scene.job == .restore
                            ? "Your current library stays in use while this copy is checked."
                            : "Your current library stays in use while the new one is prepared.", muted: true)
                action("Cancel") { choose("idle", keepLast: true) }
            case .ready:
                if direction != .b { tile { marked("Life backup · 30 Nov", "ZIP · 1.2 GB") } }
                bodyText(
                    "This file contains private recordings and library data. Keep it somewhere safe, off this phone.")
                action("Share backup", filled: true) { scene.handoff = .share }
            case .restored:
                bodyText(
                    scene.last == .recovery
                        ? "The separate restored copy is ready. Your previous library remains in its folder."
                        : scene.already
                            ? "The separate copy already exists. Nothing was written again. Your current library is still in use."
                            : "Life checked the backup and restored it into a separate folder. Your current library is unchanged."
                )
                if direction != .b {
                    tile {
                        title("Separate copy")
                        bodyText(folder, muted: true)
                        reportFacts
                    }
                }
                if scene.omitted {
                    status("Not restored: Older export notes")
                    bodyText("This export does not contain those notes.", muted: true)
                }
                bodyText("Use this copy to replace this phone’s library at the next launch.", muted: true)
                action("Use restored copy", filled: true) { scene.handoff = .confirm }
            case .scheduled:
                bodyText(
                    "Close Life from the app switcher, then open it again. Your current library stays in use until then."
                )
                bodyText("Recordings and changes since the backup will remain in the previous folder.", muted: true)
            case .failed:
                bodyText(scene.reason)
                bodyText(
                    scene.last == .recovery
                        ? "Your previous library folder was not changed."
                        : scene.job == .create
                            ? "No backup is ready to share."
                            : scene.job == .restore
                                ? "Your current library is unchanged." : "Your current library is still in use.",
                    muted: true)
                action("OK") { choose("idle", keepLast: true) }
            }
        }

        @ViewBuilder private var otherActions: some View {
            if scene.last != .recovery && (scene.phase == .ready || scene.phase == .restored) {
                if scene.job == .create {
                    create("New backup")
                    bodyText("Unzip your backup in Files before restoring.", muted: true)
                    restore()
                } else {
                    restore("Restore another")
                    create()
                }
            }
        }

        @ViewBuilder private var recovery: some View {
            bodyText("Keep that folder. Your previous library is not open.")
            bodyText("If you have an intact backup, unzip it in Files and restore a separate copy.", muted: true)
            restore(filled: true)
        }

        @ViewBuilder private var nextStep: some View {
            if scene.last == .recovery && scene.phase == .idle {
                VStack(alignment: .leading, spacing: Metrics.Spacing.m) {
                    title("Recover your library", .question)
                    recovery
                }
            } else if scene.phase == .idle {
                VStack(alignment: .leading, spacing: Metrics.Spacing.m) {
                    title(headline, .question)
                    bodyText("Make one ZIP file you can keep somewhere safe, or bring back a backup you already have.")
                    bodyText(contents, muted: true)
                    create(filled: true)
                }
                VStack(alignment: .leading, spacing: Metrics.Spacing.m) {
                    title("Have a backup already?")
                    bodyText(restoreHelp, muted: true)
                    restore()
                }
            } else {
                VStack(alignment: .leading, spacing: Metrics.Spacing.m) {
                    title(headline, .question)
                    result
                }
                VStack(alignment: .leading, spacing: Metrics.Spacing.m) { otherActions }
            }
        }

        private func copyCard<Content: View>(_ name: String, _ detail: String, @ViewBuilder content: () -> Content)
            -> some View
        {
            VStack(alignment: .leading, spacing: Metrics.Spacing.m) {
                marked(name, detail, prominent: true)
                content()
            }.box()
        }

        @ViewBuilder private var copyFirst: some View {
            if scene.last == .recovery && scene.phase == .idle {
                copyCard("Recover a library", "") { recovery }
            } else if scene.phase == .idle {
                title("Backup and restore", .question)
                copyCard("A backup file", "ZIP of this phone") {
                    bodyText(contents, muted: true); create(filled: true)
                }
                copyCard("A restored copy", "From a folder in Files") {
                    bodyText(restoreHelp, muted: true); restore()
                }
            } else {
                title(headline, .profileName)
                copyCard(
                    scene.job == .create
                        ? (scene.phase == .ready ? "Life backup · 30 Nov" : "Backup file") : "Restored library",
                    scene.phase == .ready
                        ? "ZIP · 1.2 GB"
                        : scene.phase == .restored
                            ? folder
                            : scene.phase == .working
                                ? "In progress" : scene.phase == .scheduled ? "Next launch" : "Not completed"
                ) {
                    if scene.phase == .restored { reportFacts }
                    result
                }
                otherActions
            }
        }

        private var isBusy: Bool { scene.phase == .working || scene.phase == .scheduled }

        @ViewBuilder private var twoJobs: some View {
            title("Backup and restore", .profileName)
            VStack(alignment: .leading, spacing: Metrics.Spacing.xl) {
                VStack(alignment: .leading, spacing: Metrics.Spacing.m) {
                    if scene.last == .recovery && scene.phase == .idle {
                        title("Create a backup")
                        bodyText("Your previous library is not open.", muted: true)
                        create(disabled: true)
                    } else if scene.phase == .idle {
                        marked("Create a backup", "Save a ZIP of this phone")
                        bodyText(contents, muted: true)
                        create()
                    } else if scene.job == .create {
                        title("Create a backup")
                        title(headline, .header)
                        result
                        if scene.phase == .ready { create("New backup") }
                    } else {
                        create(disabled: isBusy || scene.last == .recovery)
                    }
                }
                VStack(alignment: .leading, spacing: Metrics.Spacing.m) {
                    if scene.last == .recovery && scene.phase == .idle {
                        title("Restore a backup")
                        bodyText(
                            "Keep the previous folder. If you have an intact backup, unzip it in Files and restore a separate copy."
                        )
                        restore(filled: true)
                    } else if scene.phase == .idle {
                        marked("Restore a backup", "Bring back a saved copy", icon: .open)
                        bodyText(restoreHelp, muted: true)
                        restore()
                    } else if scene.job != .create {
                        title("Restore a backup")
                        title(headline, .header)
                        result
                        if scene.phase == .restored { restore("Restore another") }
                    } else {
                        bodyText("Unzip in Files first.", muted: true)
                        restore(disabled: isBusy)
                    }
                }
            }
        }

        private func nativeHandoff(_ handoff: BackupScene.Handoff) -> some View {
            VStack(alignment: .leading, spacing: Metrics.Spacing.m) {
                bodyText(handoff == .confirm ? "System confirmation" : "System handoff · illustration", muted: true)
                switch handoff {
                case .share:
                    title("iOS share sheet", .header)
                    bodyText("Life backup 2026-11-30 1432.zip")
                    bodyText(
                        "Choose a destination in the system share sheet. Closing it does not tell Life a copy was saved.",
                        muted: true)
                    action("Close sheet") { scene.handoff = nil }
                case .picker:
                    title("iOS Files picker", .header)
                    bodyText("Select the unzipped backup folder, not the ZIP file.")
                    tile { marked("Life backup 2026-11-30 1432", "Folder in Files") }
                    action("Select folder", filled: true) { work("restoring", then: "restored") }
                    action("Cancel") { scene.handoff = nil }
                case .confirm:
                    title("Use this restored library?", .header)
                    bodyText(
                        "On the next launch, the restored library replaces your current library. The current one is kept in a previous folder and never deleted. Recordings and changes made since the backup will remain only in that previous folder. Playback audio will be rebuilt."
                    )
                    bodyText(
                        "If the switch fails, Life tries to put the current library back. If that fails too, it tells you where the previous library is kept.",
                        muted: true)
                    HStack(spacing: Metrics.Spacing.s) {
                        action("Cancel") { scene.handoff = nil }
                        action("Use next launch", filled: true) { work("preparing", then: "scheduled") }
                    }
                }
            }
            .padding(Metrics.gutter)
            .background(Palette.sheet, in: .rect(cornerRadius: Metrics.Radius.sheet))
            .accessibilityAddTraits(.isModal)
        }
    }
#endif
