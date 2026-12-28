import AppKit
import LifeAppCore
import SwiftUI

/// Step 2, unified Mac Permissions screen ("Let's make you a power user" — Variant C: four System Settings tiles +
/// one expandable row for the five quick Allow dialogs).
struct PermissionsStep: View {
    let setup: Setup
    @Environment(\.accessibilityReduceMotion) private var still
    @State private var unlockObserver: (any NSObjectProtocol)?

    var body: some View {
        SetupPage(
            setup: setup,
            answer: setup.permissionsFooterAnswer,
            isAnswerOn: !setup.isCheckingPermissions,
            isAnswerCream: setup.isPermissionsFooterCream,
            footerNote: setup.permissionsFooterNote,
            act: { setup.completePermissions() }
        ) {
            Part(at: 0) { Question(setup.permissionsTitle) }
            Part(at: 1) { Lead(setup.permissionsLead) }

            if setup.hasRestartPendingPermission {
                Part(at: 2) { reopenBanner }
            }

            Part(at: 3) {
                VStack(spacing: Brand.Spacing.s) {
                    ForEach(setup.applicableSystemPermissions) { id in
                        systemTile(for: id)
                    }
                }
            }

            if !setup.applicableQuickPermissions.isEmpty {
                Part(at: 4) {
                    quickGroupTile
                        .padding(.top, Brand.Spacing.xs)
                }
            }
        }
        .animation(still ? nil : Brand.Motion.standard, value: setup.expandedPermission)
        .animation(still ? nil : Brand.Motion.standard, value: setup.isQuickPermissionsExpanded)
        .animation(still ? nil : Brand.Motion.standard, value: setup.hasRestartPendingPermission)
        .task { await setup.enterPermissions() }
        .onReceive(NotificationCenter.default.publisher(for: NSApplication.didBecomeActiveNotification)) { _ in
            handleDidBecomeActive()
        }
        .onAppear {
            startUnlockObserver()
        }
        .onDisappear {
            stopUnlockObserver()
        }
    }

    private func handleDidBecomeActive() {
        Task { await setup.refreshPermissions(becameActive: true) }
    }

    private func startUnlockObserver() {
        guard unlockObserver == nil else { return }
        unlockObserver = DistributedNotificationCenter.default().addObserver(
            forName: NSNotification.Name("com.apple.screenIsUnlocked"),
            object: nil,
            queue: .main
        ) { _ in
            Task { @MainActor in await setup.refreshPermissions() }
        }
    }

    private func stopUnlockObserver() {
        if let unlockObserver {
            DistributedNotificationCenter.default().removeObserver(unlockObserver)
            self.unlockObserver = nil
        }
    }

    // MARK: - Reopen Banner

    private var reopenBanner: some View {
        HStack(spacing: Brand.Spacing.content) {
            Image(nsImage: Brand.lifeL)
                .resizable()
                .scaledToFit()
                .foregroundStyle(Brand.on)
                .padding(Brand.Spacing.s)
                .frame(width: Brand.Size.integrationIcon, height: Brand.Size.integrationIcon)
                .background(Brand.fg, in: RoundedRectangle(cornerRadius: Brand.Radius.compact))
                .accessibilityHidden(true)
            VStack(alignment: .leading, spacing: Brand.Spacing.optical) {
                Text(Setup.reopenBannerTitle)
                    .font(Brand.sans(Brand.TextSize.body, Brand.Weight.semibold))
                Text(setup.reopenFailure ?? Setup.reopenBannerDetail)
                    .font(Brand.sans(Brand.TextSize.line))
                    .foregroundStyle(Brand.muted)
                    .fixedSize(horizontal: false, vertical: true)
            }
            Spacer(minLength: Brand.Spacing.s)
            permissionChip(setup.isReopeningLife ? "Reopening…" : "Reopen Life", isCream: true) {
                setup.reopenLifeForPermissions()
            }
            .disabled(setup.isReopeningLife || setup.isAskingPermission)
        }
        .padding(.vertical, Brand.Spacing.m)
        .padding(.horizontal, Brand.Spacing.l)
        .background(Brand.tile, in: RoundedRectangle(cornerRadius: Brand.block))
    }

    // MARK: - System Settings Tile

    private func systemTile(for id: PermissionID) -> some View {
        let state = setup.permissionState(id)
        let isExpanded = setup.expandedPermission == id

        return VStack(alignment: .leading, spacing: Brand.Spacing.none) {
            rowHeader(id: id, state: state, isExpanded: isExpanded, minHeight: 62)
            if isExpanded {
                rowBody(for: id, state: state)
                    .padding(.top, Brand.Spacing.optical)
                    .padding(.bottom, Brand.Spacing.l)
                    .transition(still ? .identity : .opacity)
            }
        }
        .padding(.horizontal, Brand.Spacing.l)
        .background(Brand.tile, in: RoundedRectangle(cornerRadius: Brand.block))
    }

    // MARK: - Quick Permissions Expandable Row

    private var quickGroupTile: some View {
        let isExpanded = setup.isQuickPermissionsExpanded
        let onCount = setup.quickOnCount
        let total = setup.quickTotalCount
        let offRows = setup.quickOffPermissions
        let anyDenied = setup.applicableQuickPermissions.contains { setup.permissionState($0) == .denied }

        let subtitle: String =
            if total == 0 {
                "All off, as you chose"
            } else if onCount == total {
                total == setup.applicableQuickPermissions.count ? "All \(total) are on" : "All you chose are on"
            } else if offRows.count > 1 {
                "\(onCount) of \(total). Your Mac asks, you press Allow each time"
            } else if anyDenied {
                "\(onCount) of \(total). One needs System Settings"
            } else {
                "\(onCount) of \(total)"
            }

        return VStack(alignment: .leading, spacing: Brand.Spacing.none) {
            HStack(spacing: Brand.Spacing.m) {
                Button {
                    setup.isQuickPermissionsExpanded.toggle()
                } label: {
                    HStack(spacing: Brand.Spacing.content) {
                        iconWell("slider.horizontal.3")
                        VStack(alignment: .leading, spacing: Brand.Spacing.optical) {
                            HStack(spacing: Brand.Spacing.xs) {
                                Text("Quick permissions")
                                    .font(Brand.sans(Brand.TextSize.body, Brand.Weight.semibold))
                                chevron(expanded: isExpanded)
                            }
                            Text(subtitle)
                                .font(Brand.sans(Brand.TextSize.line))
                                .foregroundStyle(Brand.muted)
                                .fixedSize(horizontal: false, vertical: true)
                        }
                        Spacer(minLength: Brand.Spacing.s)
                    }
                    .padding(.vertical, Brand.Spacing.s)
                    .contentShape(Rectangle())
                }
                .buttonStyle(.plain)

                quickGroupTrailing(onCount: onCount, total: total, offRows: offRows)
            }

            if isExpanded {
                VStack(spacing: Brand.Spacing.none) {
                    ForEach(setup.applicableQuickPermissions) { id in
                        quickSubRow(for: id)
                    }
                }
                .padding(.bottom, Brand.Spacing.s)
                .transition(still ? .identity : .opacity)
            }
        }
        .padding(.horizontal, Brand.Spacing.l)
        .background(Brand.tile, in: RoundedRectangle(cornerRadius: Brand.block))
    }

    @ViewBuilder
    private func quickGroupTrailing(onCount: Int, total: Int, offRows: [PermissionID]) -> some View {
        if setup.isCheckingPermissions {
            Spinner()
        } else if setup.isRunningQuickSequence {
            HStack(spacing: Brand.Spacing.s) {
                Spinner()
                Text("\(max(1, total - offRows.count)) of \(total)")
                    .font(Brand.sans(Brand.TextSize.line))
                    .foregroundStyle(Brand.muted)
            }
        } else if total == 0 {
            EmptyView()
        } else if onCount == total {
            okTick
        } else if offRows.count > 1 {
            permissionChip("Allow \(offRows.count) in a row", isCream: false) {
                Task { await setup.allowQuickPermissionsInARow() }
            }
        } else if let only = offRows.first {
            permissionChip("Allow", isCream: false) {
                Task { await setup.actOnPermission(only) }
            }
        }
    }

    private func quickSubRow(for id: PermissionID) -> some View {
        let state = setup.permissionState(id)
        let isExpanded = setup.expandedPermission == id

        return VStack(alignment: .leading, spacing: Brand.Spacing.none) {
            rowHeader(id: id, state: state, isExpanded: isExpanded, minHeight: 46)
            if isExpanded {
                rowBody(for: id, state: state)
                    .padding(.leading, 46)
                    .padding(.bottom, Brand.Spacing.content)
                    .transition(still ? .identity : .opacity)
            }
        }
    }

    // MARK: - Shared Row Header & Trailing Control

    private func rowHeader(id: PermissionID, state: PermissionState, isExpanded: Bool, minHeight: CGFloat) -> some View
    {
        let title = id.title(macOSMajor: setup.macOSMajorVersion)
        let (subtitle, isFlagged) = subtitleFor(id: id, state: state)

        return HStack(spacing: Brand.Spacing.m) {
            Button {
                setup.expandedPermission = isExpanded ? nil : id
                setup.showNotListedHelp = false
            } label: {
                HStack(spacing: Brand.Spacing.content) {
                    iconWell(symbolName(for: id))
                    VStack(alignment: .leading, spacing: Brand.Spacing.optical) {
                        HStack(spacing: Brand.Spacing.xs) {
                            Text(title)
                                .font(Brand.sans(Brand.TextSize.body, Brand.Weight.semibold))
                            chevron(expanded: isExpanded)
                        }
                        Text(subtitle)
                            .font(Brand.sans(Brand.TextSize.line))
                            .foregroundStyle(isFlagged ? Brand.flag : Brand.muted)
                            .fixedSize(horizontal: false, vertical: true)
                    }
                    Spacer(minLength: Brand.Spacing.s)
                }
                .frame(minHeight: minHeight)
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)

            trailingControl(for: id, state: state)
        }
    }

    @ViewBuilder
    private func trailingControl(for id: PermissionID, state: PermissionState) -> some View {
        let isCream = setup.creamPermissionRow == id
        switch state {
        case .on, .reverified:
            okTick
        case .restricted:
            Text("Can’t be changed here")
                .font(Brand.sans(Brand.TextSize.line))
                .foregroundStyle(Brand.muted)
        case .optedOut:
            Text("Off, as you chose")
                .font(Brand.sans(Brand.TextSize.line))
                .foregroundStyle(Brand.muted)
        case .locked:
            Text("Mac is locked")
                .font(Brand.sans(Brand.TextSize.line))
                .foregroundStyle(Brand.muted)
        case .checking:
            Spinner()
        case .opening:
            HStack(spacing: Brand.Spacing.s) {
                Spinner()
                Text("Opening")
                    .font(Brand.sans(Brand.TextSize.line))
                    .foregroundStyle(Brand.muted)
            }
        case .waiting:
            HStack(spacing: Brand.Spacing.s) {
                Spinner()
                Text("Waiting for you")
                    .font(Brand.sans(Brand.TextSize.line))
                    .foregroundStyle(Brand.muted)
            }
        case .restart:
            Text("Reopen to check")
                .font(Brand.sans(Brand.TextSize.line))
                .foregroundStyle(Brand.muted)
        case .refused:
            permissionChip("Fix it", isCream: isCream) {
                Task { await setup.repairPermission(id) }
            }
        case .fail:
            permissionChip("Check again", isCream: isCream) {
                Task { await setup.actOnPermission(id) }
            }
        case .denied:
            permissionChip("Open Settings", isCream: isCream) {
                Task { await setup.actOnPermission(id) }
            }
        case .off:
            permissionChip(id.isQuick ? "Allow" : "Open Settings", isCream: isCream) {
                Task { await setup.actOnPermission(id) }
            }
        }
    }

    // MARK: - Expanded Row Body

    @ViewBuilder
    private func rowBody(for id: PermissionID, state: PermissionState) -> some View {
        VStack(alignment: .leading, spacing: Brand.Spacing.row) {
            switch state {
            case .denied:
                if id.isQuick {
                    Sentence("Your Mac asks only once. You can still turn it on in System Settings.")
                } else {
                    Sentence("Life is in the list, but its switch is off. Turn it on for these:")
                    benefitsList(id.benefits)
                }
            case .restricted:
                Sentence(
                    "A work or school profile, or Screen Time, decides this one. Whoever looks after this Mac can allow it."
                )
                Sentence("Life carries on without it, and notices by itself if that changes.")
            case .optedOut:
                Sentence("Life won’t ask your Mac for it. Changed your mind?")
                permissionChip("Use it after all", isCream: false) {
                    Task { await setup.actOnPermission(id) }
                }
            case .locked:
                Sentence(
                    "Only a person at this Mac can press the switch. Unlock it, and System Settings opens right where you were."
                )
            case .fail:
                Sentence("It may already be on. Life looks again when you come back to this window.")
            case .refused:
                Sentence(Setup.refusedRowDetail)
                permissionChip("Open Settings", isCream: false) {
                    Task { await setup.actOnPermission(id) }
                }
            case .restart:
                Sentence(Setup.restartRowDetail)
                HStack(spacing: Brand.Spacing.s) {
                    permissionChip("Open again", isCream: false) {
                        Task { await setup.actOnPermission(id) }
                    }
                    if id == .fullDiskAccess {
                        notListedButton
                    }
                }
                if id == .fullDiskAccess && setup.showNotListedHelp {
                    notListedHelpBox
                }
            case .opening, .waiting:
                if id.isQuick {
                    Sentence("Your Mac is asking now. Press Allow.")
                } else {
                    NumberedStep(n: 1, words: "Switch on Life in the list.")
                    NumberedStep(
                        n: 2,
                        words: id.needsReopen
                            ? "Choose Quit & Reopen. You come back right here."
                            : "That’s it. The check appears here by itself."
                    )
                    HStack(spacing: Brand.Spacing.s) {
                        permissionChip("Open again", isCream: false) {
                            Task { await setup.actOnPermission(id) }
                        }
                        if id == .fullDiskAccess {
                            notListedButton
                        }
                    }
                    if id == .fullDiskAccess && setup.showNotListedHelp {
                        notListedHelpBox
                    }
                }
            case .on, .reverified:
                if id == .fullDiskAccess && setup.permissionsMailNeverOpened {
                    Sentence(
                        "Life can read Apple Mail, but Mail hasn’t been opened on this Mac yet, so it’s empty. Open it once and Life picks it up."
                    )
                    permissionChip("Open Mail", isCream: false) {
                        if let mailURL = NSWorkspace.shared.urlForApplication(withBundleIdentifier: "com.apple.mail") {
                            NSWorkspace.shared.open(mailURL)
                        }
                    }
                } else {
                    defaultDetails(for: id)
                }
            case .off, .checking:
                defaultDetails(for: id)
                if id == .fullDiskAccess && state == .off {
                    notListedButton
                    if setup.showNotListedHelp {
                        notListedHelpBox
                    }
                }
            }
        }
    }

    @ViewBuilder
    private func defaultDetails(for id: PermissionID) -> some View {
        Sentence(id.why)
        if !id.benefits.isEmpty {
            benefitsList(id.benefits)
        }
        if let privacy = id.privacyNote {
            PrivacyLine(privacy)
        }
    }

    private func benefitsList(_ items: [String]) -> some View {
        VStack(alignment: .leading, spacing: Brand.Spacing.compact) {
            ForEach(items, id: \.self) { item in
                HStack(alignment: .firstTextBaseline, spacing: Brand.Spacing.s) {
                    Text("•")
                        .font(Brand.sans(Brand.TextSize.line))
                        .foregroundStyle(Brand.faint)
                    Text(item)
                        .font(Brand.sans(Brand.TextSize.line))
                        .foregroundStyle(Brand.muted)
                        .fixedSize(horizontal: false, vertical: true)
                }
            }
        }
    }

    private var notListedButton: some View {
        Button {
            setup.showNotListedHelp.toggle()
        } label: {
            HStack(spacing: Brand.Spacing.xs) {
                Text("Life isn’t listed?")
                    .font(Brand.sans(Brand.TextSize.line, Brand.Weight.semibold))
                chevron(expanded: setup.showNotListedHelp)
            }
            .foregroundStyle(Brand.muted)
            .frame(minHeight: Brand.Size.compactControlHeight)
        }
        .buttonStyle(.plain)
    }

    private var notListedHelpBox: some View {
        VStack(alignment: .leading, spacing: Brand.Spacing.s) {
            Sentence("Press + under the list and choose Life in Applications, or drag Life in from Finder.")
            permissionChip("Show Life in Finder", isCream: false) {
                NSWorkspace.shared.activateFileViewerSelecting([Bundle.main.bundleURL])
            }
        }
    }

    // MARK: - Helpers

    private func subtitleFor(id: PermissionID, state: PermissionState) -> (String, Bool) {
        switch state {
        case .refused:
            return ("Still off. Life can fix it", true)
        case .denied:
            return (id.deniedLine, true)
        case .fail:
            return ("Life couldn’t check this one", true)
        case .restricted:
            return ("This Mac’s manager keeps it off", false)
        case .optedOut:
            return ("You turned this off in Life", false)
        case .locked:
            return ("Goes on once this Mac is unlocked", false)
        case .reverified:
            return ("On. Life looked again after reopening", false)
        case .on where id == .fullDiskAccess && setup.permissionsMailNeverOpened:
            return ("On. Open Mail once, so there is something to read", false)
        case .off where id == .screenRecording && setup.permissionsMode == .move && setup.screenOnPhone != true:
            return ("Only if you work on this Mac", false)
        default:
            return (id.subtitle, false)
        }
    }

    private func symbolName(for id: PermissionID) -> String {
        switch id {
        case .fullDiskAccess: "externaldrive"
        case .screenRecording: "display"
        case .accessibility: "cursorarrow.click"
        case .loginItems: "power"
        case .contacts: "person.crop.rectangle"
        case .calendars: "calendar"
        case .reminders: "checklist"
        case .photos: "photo"
        case .messages: "bubble.left"
        }
    }

    private func iconWell(_ symbol: String) -> some View {
        Image(systemName: symbol)
            .font(Brand.system(size: Brand.FontSize.body, weight: .medium))
            .foregroundStyle(Brand.fg)
            .frame(width: Brand.Size.integrationIcon, height: Brand.Size.integrationIcon)
            .background(Brand.tint, in: RoundedRectangle(cornerRadius: Brand.Radius.compact))
            .accessibilityHidden(true)
    }

    private func chevron(expanded: Bool) -> some View {
        Image(systemName: "chevron.right")
            .font(Brand.system(size: Brand.FontSize.caption, weight: .semibold))
            .foregroundStyle(Brand.faint)
            .rotationEffect(expanded ? .degrees(90) : .zero)
            .accessibilityHidden(true)
    }

    private var okTick: some View {
        Image(systemName: "checkmark")
            .font(Brand.system(size: Brand.FontSize.statusGlyph, weight: .bold))
            .foregroundStyle(Brand.on)
            .frame(width: Brand.Size.statusSymbol, height: Brand.Size.statusSymbol)
            .background(Brand.ok, in: Circle())
            .accessibilityLabel("On")
    }

    private func permissionChip(_ title: String, isCream: Bool, act: @escaping () -> Void) -> some View {
        Button(action: act) {
            Text(title)
                .font(Brand.sans(Brand.TextSize.line, Brand.Weight.semibold))
                .foregroundStyle(isCream ? Brand.on : Brand.fg)
                .padding(.horizontal, Brand.Spacing.content)
                .frame(minHeight: Brand.Size.controlHeight)
                .background(isCream ? Brand.fg : Brand.tint, in: Brand.pill)
        }
        .buttonStyle(.plain)
    }
}
