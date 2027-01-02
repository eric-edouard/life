import Foundation
import LifeAppWire

/// Every macOS permission row on the unified Permissions page ("Let's make you a power user", Variant C).
public enum PermissionID: String, CaseIterable, Identifiable, Sendable {
    case fullDiskAccess = "full_disk_access"
    case screenRecording = "screen_recording"
    case accessibility = "accessibility"
    case loginItems = "login_items"
    case contacts = "contacts"
    case calendars = "calendars"
    case reminders = "reminders"
    case photos = "photos"
    case messages = "automation"

    public var id: String { rawValue }

    /// The four System Settings tiles shown at the top level.
    public static let systemSettings: [PermissionID] = [
        .fullDiskAccess, .screenRecording, .accessibility, .loginItems,
    ]

    /// The five one-press Allow dialogs grouped under the expandable Quick permissions row.
    public static let quick: [PermissionID] = [
        .contacts, .calendars, .reminders, .photos, .messages,
    ]

    public var isQuick: Bool { Self.quick.contains(self) }

    /// Permissions that macOS activates only after Life quits and reopens.
    public var needsReopen: Bool {
        self == .fullDiskAccess || self == .screenRecording
    }

    /// The macOS service whose entry for Life can be cleared, so macOS asks again (`Setup.repairPermission`). Only those
    /// shown to come back afterwards: Full Disk Access has no question of its own to ask again with.
    public var clearableService: String? {
        switch self {
        case .screenRecording: "ScreenCapture"
        case .accessibility: "Accessibility"
        case .calendars: "Calendar"
        default: nil
        }
    }

    /// `tccutil`'s arguments to clear one app's entry for this permission alone; nil when it can't be cleared, or without
    /// the app's id: `tccutil` would then clear every app's.
    public func clearArguments(bundleID: String?) -> [String]? {
        guard let clearableService, let bundleID, !bundleID.isEmpty else { return nil }
        return ["reset", clearableService, bundleID]
    }

    /// macOS 27 renamed Accessibility to "Device Control and Data Access".
    public static func accessibilityTitle(macOSMajor: Int = ProcessInfo.processInfo.operatingSystemVersion.majorVersion)
        -> String
    {
        macOSMajor >= 27 ? "Device Control and Data Access" : "Accessibility"
    }

    public func title(macOSMajor: Int = ProcessInfo.processInfo.operatingSystemVersion.majorVersion) -> String {
        switch self {
        case .fullDiskAccess: "Full Disk Access"
        case .screenRecording: "Screen Recording"
        case .accessibility: Self.accessibilityTitle(macOSMajor: macOSMajor)
        case .loginItems: "Login Items"
        case .contacts: "Contacts"
        case .calendars: "Calendars"
        case .reminders: "Reminders"
        case .photos: "Photos"
        case .messages: "Messages"
        }
    }

    public var subtitle: String {
        switch self {
        case .fullDiskAccess: "App and website activity, calls and older WhatsApp chats"
        case .screenRecording: "See this Mac"
        case .accessibility: "Agents and your phone can click here"
        case .loginItems: "Life starts when your Mac does"
        case .contacts: "Names instead of numbers"
        case .calendars: "Your schedule, and events you approve"
        case .reminders: "The to-dos you already keep"
        case .photos: "Find a photo or a receipt by asking"
        case .messages: "React, reply, edit and unsend"
        }
    }

    public var deniedLine: String {
        switch self {
        case .fullDiskAccess: "Life can’t read protected Mac data yet"
        case .screenRecording: "Life can’t see this Mac yet"
        case .accessibility: "Agents and your phone can’t click yet"
        case .loginItems: "Switched off in System Settings"
        default: "You said no when your Mac asked"
        }
    }

    public var why: String {
        switch self {
        case .fullDiskAccess:
            "Turn on Life in Full Disk Access. Approve the change if asked, then choose Quit & Reopen. Life will check again when it opens."
        case .screenRecording: "Lets Life see this screen. It can’t click or type."
        case .accessibility: "Lets Life’s agents click and type on this Mac, and lets your phone control it."
        case .loginItems: "After a restart, Life is back before you are."
        case .contacts: "Matches names, numbers and emails, so Life knows who you’re talking to."
        case .calendars: "Reads your schedule, and adds the events you approve."
        case .reminders: "Reads your Apple Reminders, and adds or ticks off the ones you ask for."
        case .photos: "Finds photos, receipts and screenshots when you ask."
        case .messages: "Lets Life react, reply, edit and unsend in Messages, when you tap."
        }
    }

    public var benefits: [String] {
        switch self {
        case .fullDiskAccess:
            [
                "Find anything in Messages, Apple Notes and Apple Mail",
                "Remember app and website activity, calls and older WhatsApp chats",
                "Find a Life backup in your cloud folders",
            ]
        case .screenRecording:
            [
                "Remember the words on your screen",
                "See this Mac from your phone",
            ]
        case .accessibility:
            [
                "Agents use your apps for you",
                "Your phone clicks and types here",
                "Your password is typed at the lock screen when you unlock from your phone",
                "React and reply in Messages",
            ]
        case .loginItems:
            ["Opens Life when you log in"]
        default: []
        }
    }

    public var privacyNote: String? {
        switch self {
        case .fullDiskAccess: "Life reads only the sources you choose."
        case .screenRecording: "Nothing starts yet. You choose each one next."
        case .accessibility:
            "Your Mac’s own warning lists all this switch could allow. Life uses it for these. It covers Life and its own tools, never your other apps."
        case .loginItems: "Only this. Unlocking from your phone asks on its own page."
        default: nil
        }
    }

    public var settingsPaneURL: URL? {
        let raw: String? =
            switch self {
            case .fullDiskAccess: "x-apple.systempreferences:com.apple.preference.security?Privacy_AllFiles"
            case .screenRecording: "x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture"
            case .accessibility: "x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility"
            case .loginItems: nil
            case .contacts: "x-apple.systempreferences:com.apple.preference.security?Privacy_Contacts"
            case .calendars: "x-apple.systempreferences:com.apple.preference.security?Privacy_Calendars"
            case .reminders: "x-apple.systempreferences:com.apple.preference.security?Privacy_Reminders"
            case .photos: "x-apple.systempreferences:com.apple.preference.security?Privacy_Photos"
            case .messages: "x-apple.systempreferences:com.apple.preference.security?Privacy_Automation"
            }
        return raw.flatMap(URL.init(string:))
    }

    /// Maps `life-eventkit access status` JSON keys or URL `?row=` parameters to a permission row.
    public init?(wireName: String) {
        if let direct = PermissionID(rawValue: wireName) {
            self = direct
        } else if wireName == "messages" {
            self = .messages
        } else {
            return nil
        }
    }
}

/// Every state a permission row can hold in the unified Permissions page state machine.
public enum PermissionState: String, Equatable, Sendable {
    case checking
    case off
    case opening
    case waiting
    case restart
    /// Still refused after he saw to it: macOS may hold an old yes that no longer fits this Life, so it offers Fix it.
    case refused
    case reverified
    case on
    case denied
    case restricted
    case locked
    case optedOut = "opted_out"
    case fail

    public var isOn: Bool { self == .on || self == .reverified }

    /// Only `on`, `reverified`, and explicit `optedOut` allow the "You're a power user" all-clear.
    public var countsAsPowerUser: Bool { isOn || self == .optedOut }

    /// Polling runs ONLY while at least one row is `opening` or `waiting`.
    public var needsPolling: Bool { self == .opening || self == .waiting }

    /// Maps `life-eventkit access status` string values to row state.
    public static func fromEventKit(_ raw: String?) -> PermissionState {
        switch raw {
        case "done": .on
        case "missing": .off
        case "refused": .denied
        case "restricted": .restricted
        default: .fail
        }
    }
}

extension ComputerHandoff {
    /// The permission steps this handoff still asks for, in order: its list, else its one action.
    public var accessSteps: [Step] {
        guard case .access(let check, let status) = action else { return [] }
        if let steps, !steps.isEmpty { return steps }
        return [Step(check: check, status: status, text: detail ?? title)]
    }

    /// The first step not done by what this Mac says now: the list is up to a minute old. A permission that couldn't be
    /// read, and free space, keep the list's word. Nil when every step is done.
    public func nextAccessCheck(_ now: PermissionsSnapshot) -> String? {
        var live = now.states
        live[.screenRecording] = now.freshScreenRecording
        return accessSteps.first { step in
            guard let state = PermissionID(wireName: step.check).flatMap({ live[$0] }), state != .fail else {
                return step.status != "done"
            }
            return !state.isOn
        }?.check
    }
}

/// What the second Mac's Allow does for its screen. System Settings can show Life on while macOS refuses it: a yes given to
/// a Life signed otherwise. Only clearing that entry makes macOS ask again, once per launch; System Settings is the rest.
public enum ScreenAllowStep: Equatable, Sendable {
    case clearThenAsk
    case openSettings
    /// It works by now.
    case nothing

    /// `missing`: the permissions a new process just found missing, nil when unread, which never clears one.
    public init(missing: [String]?, hasAsked: Bool) {
        guard let missing else {
            self = .openSettings
            return
        }
        guard missing.contains(PermissionID.screenRecording.rawValue) else {
            self = .nothing
            return
        }
        self = hasAsked ? .openSettings : .clearThenAsk
    }
}

/// How the Permissions page was opened.
public enum PermissionsMode: Equatable, Sendable {
    case first
    case move
    case settings
}

/// Origin stored separately from `keptStep` while `returningFromSettings` is active across Quit & Reopen.
public enum PermissionReturnOrigin: String, Sendable {
    case firstRun
    case firstRunSources
    case explicitSourceFlow
    case explicit
    case move
    case settings
}

/// Live snapshot read from Life's own runtime (never SSH).
public struct PermissionsSnapshot: Equatable, Sendable {
    public var states: [PermissionID: PermissionState]
    public var isMacLocked: Bool
    public var mailNeverOpened: Bool
    /// Screen Recording as a new process reads it, `fail` when unread: the one in `states` is macOS's first answer to this
    /// process, kept until it quits.
    public var freshScreenRecording: PermissionState

    public init(
        states: [PermissionID: PermissionState] = [:],
        isMacLocked: Bool = false,
        mailNeverOpened: Bool = false,
        freshScreenRecording: PermissionState = .fail
    ) {
        self.freshScreenRecording = freshScreenRecording
        self.states = states
        self.isMacLocked = isMacLocked
        self.mailNeverOpened = mailNeverOpened
    }
}

extension Setup {
    /// Persisted after Continue, Skip or a verified grant from this first-run request.
    public static let permissionsCompleted = "setupPermissionsCompleted"
    /// Persisted while post-move Permissions is in progress so Quit & Reopen keeps `.move` mode instead of `.settings`.
    public static let movePermissionsPending = "setupMovePermissionsPending"
    /// Which row was waiting before Quit & Reopen so Life re-verifies it on return.
    public static let returningPermissionRow = "setupReturningPermissionRow"

    /// The rows sent to System Settings or into a reopen, each with the launch it was sent from (`SetupHost.launchID`).
    public static let sentPermissionRows = "setupSentPermissionRows"

    /// Honest question copy shown when returning from System Settings before macOS can confirm a reopen-required grant.
    public static let reopenBannerTitle = "Already switched it on?"
    public static let reopenBannerDetail = "Reopen Life to check. You come back right here."
    public static let restartRowDetail = "Already switched it on? Reopen Life to check, or open Settings again if not."
    public static let refusedRowDetail =
        """
        If Life is on in System Settings, your Mac kept an old yes that no longer works. \
        Fix it clears that one, then your Mac asks again.
        """

    public var isPermissionsCompleted: Bool {
        host.defaults.bool(forKey: Self.permissionsCompleted)
    }

    /// Whether a macOS permission pertains to at least one enabled feature/source on this Mac.
    /// Dead Apple frameworks (`PHPhotoLibrary`, `CNContactStore`) are never requested; FDA covers their SQLite stores.
    public func isPermissionNeededForFeatures(_ id: PermissionID) -> Bool {
        switch id {
        case .photos, .contacts:
            return false
        case .fullDiskAccess:
            if (sources.isEmpty && permissionsMode == .first) || todoListBackend == "reminders" { return true }
            let localFdaSources: Set<String> = ["imessage", "mail", "notes", "phone", "screen"]
            return sources.contains {
                localFdaSources.contains($0) || ($0 == "photos" && photosSource != "satellite")
            }
        case .screenRecording:
            return screenOnPhone == true
                || (remembersWords == true && screenSource != "satellite")
        case .accessibility:
            return screenOnPhone == true
                || unlockFromPhone == true
                || sources.contains("imessage")
        case .loginItems:
            return openAtLogin != false
        case .calendars:
            return sources.contains("calendar") || hasApplePastCalendar
        case .reminders:
            return todoListBackend == "reminders"
        case .messages:
            return sources.contains("imessage")
        }
    }

    public var applicablePermissions: [PermissionID] {
        applicableSystemPermissions + applicableQuickPermissions
    }

    public var applicableSystemPermissions: [PermissionID] { PermissionID.systemSettings.filter(isPermissionListed) }

    public var applicableQuickPermissions: [PermissionID] { PermissionID.quick.filter(isPermissionListed) }

    /// First run lists all Life uses: nothing that needs them is on yet, and later nobody may be at this Mac. Any other
    /// visit lists what an enabled feature needs, and the row it was opened at.
    private func isPermissionListed(_ id: PermissionID) -> Bool {
        if permissionsMode == .first, id != .photos, id != .contacts, id != .loginItems { return true }
        return isPermissionNeededForFeatures(id) || (permissionsMode == .settings && expandedPermission == id)
    }

    /// Opens the next row still off, as the one before it is done.
    private func openNextPermission() {
        guard expandedPermission == nil else { return }
        expandedPermission = applicableSystemPermissions.first { permissionState($0) == .off }
        if expandedPermission == nil, !quickOffPermissions.isEmpty { isQuickPermissionsExpanded = true }
    }

    public func permissionState(_ id: PermissionID) -> PermissionState {
        permissionStates[id] ?? .checking
    }

    /// True ONLY when every applicable row is `on`, `reverified`, or `optedOut` (never on `restricted`, `fail`, or `checking`).
    public var isPowerUserReady: Bool {
        applicablePermissions.allSatisfy { permissionState($0).countsAsPowerUser }
    }

    public var hasOptedOutPermissions: Bool {
        applicablePermissions.contains { permissionState($0) == .optedOut }
    }

    public var hasRestartPendingPermission: Bool {
        applicablePermissions.contains { permissionState($0) == .restart }
    }

    public var isCheckingPermissions: Bool {
        applicablePermissions.contains { permissionState($0) == .checking }
    }

    public var isAnyPermissionPolling: Bool {
        applicablePermissions.contains {
            // Accessibility or Calendars can turn on a moment after he is back.
            permissionState($0).needsPolling || (permissionState($0) == .refused && !$0.needsReopen)
        }
    }

    public var quickOffPermissions: [PermissionID] {
        applicableQuickPermissions.filter { permissionState($0) == .off }
    }

    public var quickOnCount: Int {
        applicableQuickPermissions.filter { permissionState($0).isOn }.count
    }

    public var quickTotalCount: Int {
        applicableQuickPermissions.filter { permissionState($0) != .optedOut }.count
    }

    public var permissionsTitle: String {
        if permissionsMode == .settings { return "Permissions" }
        return isPowerUserReady ? "You’re a power user" : "Let’s make you a power user"
    }

    public var permissionsLead: String {
        let chose = hasOptedOutPermissions ? " you chose" : ""
        if permissionsMode == .settings {
            return isPowerUserReady ? "All listed permissions\(chose) are on." : permissionsGapSummary
        }
        if isPowerUserReady {
            return "All listed permissions\(chose) are on. Life sets up the rest."
        }
        if permissionsMode == .move {
            let anyOn = PermissionID.allCases.contains { permissionState($0).isOn }
            return anyOn
                ? "Your memory is here. What this Mac already allowed is still on."
                : "Your memory is here. Permissions stay with each Mac, so turn them on once more."
        }
        return "Full Disk Access gives Life broad access to this Mac. You choose which sources to use."
    }

    /// Honest gap summary for Settings mode: names off rows and unchecked/failed rows separately.
    public var permissionsGapSummary: String {
        let relevant = applicablePermissions
        let gaps = relevant.filter { !permissionState($0).countsAsPowerUser }
        let unchecked = gaps.filter { [.fail, .checking].contains(permissionState($0)) }
        let off = gaps.filter { !unchecked.contains($0) }
        if !relevant.isEmpty && unchecked.count == relevant.count {
            return "Checking this Mac."
        }
        var parts: [String] = []
        if off.count == 1 {
            parts.append("\(off[0].title(macOSMajor: macOSMajorVersion)) isn’t on.")
        } else if !off.isEmpty {
            parts.append("\(off.count) permissions aren’t on.")
        }
        if unchecked.count == 1 {
            parts.append("\(unchecked[0].title(macOSMajor: macOSMajorVersion)) couldn’t be checked.")
        } else if !unchecked.isEmpty {
            parts.append("\(unchecked.count) permissions couldn’t be checked.")
        }
        return parts.joined(separator: " ")
    }

    /// Exactly one cream button on the page at a time.
    public var creamPermissionRow: PermissionID? {
        guard permissionsMode != .settings, !hasRestartPendingPermission else { return nil }
        if [.off, .denied, .fail].contains(permissionState(.fullDiskAccess)) {
            return .fullDiskAccess
        }
        // First run leads through the rest one by one; a row he closed or said no to hands the answer back to Continue.
        if permissionsMode == .first, let row = expandedPermission, !row.isQuick, permissionState(row) == .off {
            return row
        }
        if permissionsMode == .move && permissionState(.accessibility) == .denied {
            return .accessibility
        }
        return nil
    }

    public var permissionsFooterAnswer: String? {
        if permissionsMode == .settings { return "Done" }
        if isCheckingPermissions { return nil }
        let fda = permissionState(.fullDiskAccess)
        if fda.isOn { return "Continue" }
        if fda == .restricted { return "Continue without it" }
        return "Skip for now"
    }

    public var isPermissionsFooterCream: Bool {
        if permissionsMode == .settings { return true }
        return permissionState(.fullDiskAccess).isOn && creamPermissionRow == nil && !hasRestartPendingPermission
    }

    public var permissionsFooterNote: String? {
        let fda = permissionState(.fullDiskAccess)
        if isCheckingPermissions || isPowerUserReady || permissionsMode == .settings
            || hasRestartPendingPermission || [.opening, .waiting].contains(fda)
        {
            return nil
        }
        if !fda.isOn {
            return "You can skip this and still connect Google and WhatsApp for new chats."
        }
        return "Anything you leave off waits in Settings, under Permissions."
    }

    /// Opens `.permissions` on a specific row (from Settings, Overview, Sources, ComputerScreen, Unlock, or Messaging).
    public func openPermissions(row: PermissionID? = nil, mode: PermissionsMode? = nil) {
        if let mode {
            permissionsMode = mode
        } else if permissionsMode != .move, supervisor.info?.started == true {
            permissionsMode = .settings
        }
        expandedPermission = row
        if let row {
            if row.isQuick { isQuickPermissionsExpanded = true }
        }
        explicit = .permissions
        jump(to: .permissions)
    }

    /// Called when `PermissionsStep` appears: determines mode, opens any focused/denied row, and runs one live read.
    public func enterPermissions() async {
        let visit = permissionVisit
        if explicit == .permissions, permissionsMode != .move, supervisor.info?.started == true {
            permissionsMode = .settings
        }
        let returnedRow = host.defaults.string(forKey: Self.returningPermissionRow).flatMap(
            PermissionID.init(wireName:))
        await refreshPermissions(returnedRow: returnedRow)
        guard isStillOnPermissions(visit) else { return }
        if permissionsMode != .first {
            await readSettings(refreshVoice: false)
            guard isStillOnPermissions(visit) else { return }
            await refreshPermissions()
            guard isStillOnPermissions(visit) else { return }
        } else {
            openNextPermission()
        }
        if let focus = pendingPermissionRow {
            pendingPermissionRow = nil
            expandedPermission = focus
            if focus.isQuick { isQuickPermissionsExpanded = true }
        } else if permissionsMode == .move, expandedPermission == nil {
            if let denied = applicablePermissions.first(where: { permissionState($0) == .denied }) {
                expandedPermission = denied
                if denied.isQuick { isQuickPermissionsExpanded = true }
            }
        } else if permissionsMode == .settings, expandedPermission == nil {
            if let missing = applicablePermissions.first(where: { !permissionState($0).countsAsPowerUser }) {
                expandedPermission = missing
                if missing.isQuick { isQuickPermissionsExpanded = true }
            }
        }
        // Consume temporary return record after verification completes (retained through refreshPermissions above).
        if returnedRow != nil || host.defaults.bool(forKey: Self.returningFromSettings) {
            clearPermissionReturnRecord()
        }
    }

    /// Reads all ten permissions from Life's own runtime and reconciles transient states. One read at a time: a
    /// caller during one waits for the next, as that one could miss what he just did.
    public func refreshPermissions(returnedRow: PermissionID? = nil, becameActive: Bool = false) async {
        pendingActivation = pendingActivation || becameActive
        if let running = permissionRead {
            pendingPermissionRefresh = true
            _ = await running.value
            return
        }
        let visit = permissionVisit
        let read = Task { @MainActor in
            let unlocked = await readPermissionsUntilCurrent(returnedRow: returnedRow)
            permissionRead = nil
            return unlocked
        }
        permissionRead = read
        // After the read, as it asks and reads again.
        if let unlockedToOpen = await read.value, isStillOnPermissions(visit) { await actOnPermission(unlockedToOpen) }
    }

    /// Reads until no one asked for a read during the last one; the row whose System Settings opens now that this Mac is
    /// unlocked.
    private func readPermissionsUntilCurrent(returnedRow: PermissionID?) async -> PermissionID? {
        var unlockedToOpen: PermissionID?
        repeat {
            pendingPermissionRefresh = false
            let visit = permissionVisit
            let active = pendingActivation
            pendingActivation = false
            let needsQuick = !applicableQuickPermissions.isEmpty
            if needsQuick {
                let fast = await host.readPermissions(false)
                guard isStillOnPermissions(visit) else { continue }
                let row = applyPermissions(fast, returnedRow: returnedRow, becameActive: active, systemOnly: true)
                unlockedToOpen = unlockedToOpen ?? row
                guard isStillOnPermissions(visit) else { continue }
            }
            let snapshot = await host.readPermissions(needsQuick)
            guard isStillOnPermissions(visit) else { continue }
            let row = applyPermissions(snapshot, returnedRow: returnedRow, becameActive: active)
            unlockedToOpen = unlockedToOpen ?? row
        } while pendingPermissionRefresh && step == .permissions
        return unlockedToOpen
    }

    private func applyPermissions(
        _ snapshot: PermissionsSnapshot, returnedRow: PermissionID?, becameActive: Bool, systemOnly: Bool = false
    ) -> PermissionID? {
        isMacLockedForPermissions = snapshot.isMacLocked
        permissionsMailNeverOpened = snapshot.mailNeverOpened

        var newlyReverified: [PermissionID] = []
        var hasTurnedOn = false
        var unlockedToOpen: PermissionID?

        let settingsVisits = host.systemSettingsVisits()

        for id in PermissionID.allCases where !systemOnly || !id.isQuick {
            let current = permissionStates[id] ?? .checking
            if optedOutPermissions.contains(id) {
                permissionStates[id] = .optedOut
                continue
            }
            let live = snapshot.states[id] ?? .fail

            if current == .locked {
                if !snapshot.isMacLocked {
                    permissionStates[id] = live
                    if !live.isOn, unlockedToOpen == nil {
                        unlockedToOpen = id
                    }
                }
                continue
            }

            if live.isOn {
                askedInVain.remove(id)
                hasTurnedOn = hasTurnedOn || returnedRow == id || !(current.isOn || current == .checking)
                if returnedRow == id || current == .restart {
                    permissionStates[id] = .reverified
                    newlyReverified.append(id)
                } else if current != .reverified {
                    permissionStates[id] = .on
                }
                if expandedPermission == id {
                    expandedPermission = nil
                    showNotListedHelp = false
                }
                continue
            }

            if current == .refused, live != .off, live != .denied {
                // Unread or managed: no longer known to be refused, so nothing may be cleared.
                permissionStates[id] = live
                continue
            }
            if current == .refused {
                // Back in System Settings since: he may just have turned it on, so Fix it goes until a new check fails.
                if settingsVisits != settingsVisitsSeen[id] {
                    if id.needsReopen {
                        permissionStates[id] = .restart
                    } else if becameActive {
                        settingsVisitsSeen[id] = settingsVisits
                    } else {
                        permissionStates[id] = .waiting
                    }
                }
                continue
            }
            if becameActive, !id.needsReopen, id.clearableService != nil, live == .off || live == .denied,
                [.waiting, .off, .denied].contains(current), let seen = settingsVisitsSeen[id], settingsVisits != seen
            {
                settingsVisitsSeen[id] = settingsVisits
                permissionStates[id] = .refused
                continue
            }

            // Still not granted: preserve active waiting/opening/restart states while still `off`,
            // but leave `waiting` immediately when macOS reports `denied` or `restricted`.
            if current == .waiting {
                if live == .denied || live == .restricted || live == .fail {
                    permissionStates[id] = live
                } else if becameActive && !id.needsReopen {
                    permissionStates[id] = live
                } else if becameActive && id.needsReopen && live == .off {
                    // User came back from System Settings without Quit & Reopen: offer one-click reopen banner.
                    permissionStates[id] = .restart
                } else {
                    permissionStates[id] = .waiting
                }
            } else if current == .opening {
                permissionStates[id] = .opening
            } else if current == .restart {
                permissionStates[id] = .restart
            } else {
                permissionStates[id] = live == .off && askedInVain.contains(id) ? .denied : live
            }
        }

        offerFixAfterReopen()

        // Sync Screen Recording / Accessibility into `screenAccess` so other views stay accurate.
        screenAccess["screen_recording"] = permissionState(.screenRecording).isOn ? "done" : "missing"
        screenAccess["accessibility"] = permissionState(.accessibility).isOn ? "done" : "missing"

        if !newlyReverified.isEmpty {
            let settleIDs = newlyReverified
            Task { @MainActor [weak self, host] in
                do { try await host.sleep(.milliseconds(1500)) } catch { return }
                guard let self else { return }
                for id in settleIDs where self.permissionStates[id] == .reverified {
                    self.permissionStates[id] = .on
                }
            }
        }

        // After Full Disk Access is granted on a fresh install, quietly discover cloud backups (moved off Welcome).
        if permissionState(.fullDiskAccess).isOn { checkForMoveBeforeSignIn() }

        updatePermissionPolling()

        if hasTurnedOn, step == .permissions, permissionsMode == .first, !isPermissionsCompleted,
            supervisor.info?.started == false, catalog != nil
        {
            openNextPermission()
            if returnedRow != nil, !systemOnly { host.activate() }
            if isPowerUserReady {
                completePermissions()
                return nil
            }
        }
        return unlockedToOpen
    }

    /// After a reopen: a row sent to System Settings or into the reopen by an earlier launch, and still off,
    /// offers Fix it. Only if he hasn't been in System Settings since this launch: a yes given since shows only after the next reopen.
    private func offerFixAfterReopen() {
        let sent = host.defaults.dictionary(forKey: Self.sentPermissionRows) as? [String: String] ?? [:]
        let earlier = sent.filter { $0.value != host.launchID }
        guard !earlier.isEmpty else { return }
        host.defaults.set(sent.filter { $0.value == host.launchID }, forKey: Self.sentPermissionRows)
        guard host.systemSettingsVisits() == 0 else { return }
        for id in earlier.keys.compactMap(PermissionID.init(wireName:))
        where id.needsReopen && id.clearableService != nil && permissionState(id) == .off {
            settingsVisitsSeen[id] = 0
            permissionStates[id] = .refused
            expandedPermission = id
        }
    }

    private func markSent(_ rows: [PermissionID]) {
        var sent = host.defaults.dictionary(forKey: Self.sentPermissionRows) as? [String: String] ?? [:]
        for id in rows { sent[id.rawValue] = host.launchID }
        host.defaults.set(sent, forKey: Self.sentPermissionRows)
    }

    /// Fix it: clears macOS's entry of Life for this one permission, then asks again. Reads it once more first, and does
    /// nothing when it works, or when he was in System Settings since it was offered: a yes just given is never cleared.
    public func repairPermission(_ id: PermissionID) async {
        guard !isAskingPermission, !isReopeningLife, permissionState(id) == .refused else { return }
        let visit = permissionVisit
        // Held from the read to the answer, so Life never reopens between the clearing and the question.
        isAskingPermission = true
        await refreshPermissions()
        guard isStillOnPermissions(visit), permissionState(id) == .refused else {
            isAskingPermission = false
            return
        }
        if isMacLockedForPermissions {
            permissionStates[id] = .locked
            isAskingPermission = false
            return
        }
        let isCleared = await host.clearPermission(id)
        isAskingPermission = false
        // Not cleared: System Settings is what is left.
        permissionStates[id] = isCleared ? .off : .denied
        if isCleared { askedInVain.remove(id) }
        guard isStillOnPermissions(visit) else { return }
        await actOnPermission(id)
    }

    /// Handles tapping a row's primary action button ("Open Settings", "Allow", "Check again", "Use it after all").
    public func actOnPermission(_ id: PermissionID) async {
        guard !isAskingPermission, !isReopeningLife else { return }
        let state = permissionState(id)
        if state == .restricted || state.isOn || state == .checking { return }
        if state == .fail {
            permissionStates[id] = .checking
            await refreshPermissions()
            return
        }
        if state == .optedOut {
            optedOutPermissions.remove(id)
            permissionStates[id] = .off
        }
        if isMacLockedForPermissions {
            permissionStates[id] = .locked
            return
        }

        let visit = permissionVisit
        isAskingPermission = true
        defer { isAskingPermission = false }

        // A refused row's "Open Settings" goes there, like a denied one's.
        let activeState = permissionState(id) == .refused ? .denied : permissionState(id)
        if id.isQuick && activeState != .denied {
            permissionStates[id] = .waiting
            updatePermissionPolling()
            await host.askPermission(id, .off)
            if isStillOnPermissions(visit) { await refreshPermissions() }
            // The question came and went, or never came, without a yes: System Settings is what is left, until it is on.
            if [.waiting, .off].contains(permissionState(id)) {
                askedInVain.insert(id)
                permissionStates[id] = .denied
            }
            if isStillOnPermissions(visit) { updatePermissionPolling() }
            return
        }

        // System Settings pane (or denied quick row): persist return page and origin separately from keptStep.
        keep(.permissions)
        savePermissionReturnRecord(row: id)
        markSent([id])
        // This visit is for this row alone: another one, once declined, is not refused by it. One that waits for the reopen keeps its own.
        settingsVisitsSeen = settingsVisitsSeen.filter { [.refused, .restart].contains(permissionState($0.key)) }
        settingsVisitsSeen[id] = host.systemSettingsVisits()
        expandedPermission = id
        showNotListedHelp = false
        permissionStates[id] = .opening
        await host.askPermission(id, activeState)
        if permissionStates[id] == .opening {
            permissionStates[id] = .waiting
        }
        if isStillOnPermissions(visit) { updatePermissionPolling() }
    }

    /// Asks each `off` quick permission in turn, waiting for each answer; a denial does not stop the rest.
    public func allowQuickPermissionsInARow() async {
        guard !isRunningQuickSequence, !isAskingPermission else { return }
        isRunningQuickSequence = true
        isQuickPermissionsExpanded = true
        defer { isRunningQuickSequence = false }

        let visit = permissionVisit
        let targets = quickOffPermissions
        for id in targets {
            guard !Task.isCancelled, isStillOnPermissions(visit) else { return }
            if permissionState(id) != .off { continue }
            await actOnPermission(id)
            if permissionState(id) == .locked { return }
        }
    }

    /// Marks an optional permission row as explicitly opted out by the user (e.g. restored from backup).
    public func setPermissionOptedOut(_ id: PermissionID, _ optedOut: Bool) {
        if optedOut {
            optedOutPermissions.insert(id)
            permissionStates[id] = .optedOut
        } else {
            optedOutPermissions.remove(id)
            if permissionStates[id] == .optedOut {
                permissionStates[id] = .off
            }
        }
    }

    /// Persists return state and relaunches Life.app so macOS activates switched-on FDA / Screen Recording grants.
    public func reportReopenFailure() {
        isReopeningLife = false
        reopenFailure = "Life couldn’t reopen. Choose Reopen Life to try again."
    }

    private var currentPermissionReturnOrigin: PermissionReturnOrigin {
        if let permissionReturnOrigin { return permissionReturnOrigin }
        if permissionsMode == .move { return .move }
        if permissionsMode == .settings { return .settings }
        if explicit != nil { return .explicit }
        return .firstRun
    }

    private func savePermissionReturnRecord(row: PermissionID?) {
        host.defaults.set(true, forKey: Self.returningFromSettings)
        host.defaults.set(SetupStep.permissions.rawValue, forKey: Self.returningPage)
        host.defaults.set(currentPermissionReturnOrigin.rawValue, forKey: Self.returningOrigin)
        if let row {
            host.defaults.set(row.rawValue, forKey: Self.returningPermissionRow)
        }
    }

    public func reopenLifeForPermissions() {
        guard !isReopeningLife, !isAskingPermission else { return }
        keep(.permissions)
        isReopeningLife = true
        let rows = PermissionID.allCases.filter {
            permissionState($0) == .restart || permissionState($0) == .waiting
        }
        savePermissionReturnRecord(row: rows.first)
        // A row left behind by closing the page was declined there: reopening for another one sends nothing for it.
        markSent(rows.filter { settingsVisitsSeen[$0] != nil })
        host.reopenApp()
    }

    /// Continue, skip, close Settings or finish a newly verified first-run disk request.
    public func completePermissions() {
        cancelSettingsReturn()
        let returnOrigin = permissionReturnOrigin
        permissionReturnOrigin = nil
        if returnOrigin == .firstRunSources {
            permissionsMode = .first
            explicit = nil
            inSourceFlow = false
            keep(.sources)
            return
        }
        if returnOrigin == .explicitSourceFlow {
            permissionsMode = .first
            explicit = .sources
            inSourceFlow = true
            current = .sources
            return
        }
        if permissionsMode == .settings {
            explicit = nil
            host.closeWindow()
            return
        }
        let wasMove = permissionsMode == .move
        permissionsMode = .first
        host.defaults.removeObject(forKey: Self.movePermissionsPending)
        host.defaults.set(true, forKey: Self.permissionsCompleted)
        explicit = nil
        if wasMove {
            showMoveList()
            return
        }
        let firstRun = catalog.map(SetupStep.firstRun) ?? []
        if let idx = firstRun.firstIndex(of: .permissions),
            let next = firstRun[(idx + 1)...].first(where: { live.contains($0) })
        {
            keep(next)
        } else {
            end()
        }
    }

    /// Starts 0.75s polling ONLY while a row is `opening` or `waiting`, and stops it immediately once none wait.
    func updatePermissionPolling() {
        guard isAnyPermissionPolling else {
            stopPermissionPolling()
            return
        }
        guard permissionPollingTask == nil else { return }
        permissionPollingTask = Task { @MainActor [weak self, host] in
            while !Task.isCancelled {
                do { try await host.sleep(.milliseconds(750)) } catch { return }
                guard let self, !Task.isCancelled else { return }
                guard self.step == .permissions, self.isAnyPermissionPolling else {
                    self.permissionPollingTask = nil
                    return
                }
                await self.refreshPermissions()
            }
        }
    }

    /// Whether work begun on `visit` may go on: he left by any way, Back and the menu included, and it reads, asks and clears
    /// nothing more.
    private func isStillOnPermissions(_ visit: Int) -> Bool { visit == permissionVisit && step == .permissions }

    /// The window closed or the page is done: whatever still waits for a read or an answer ends there.
    func leavePermissions() {
        permissionVisit += 1
        pendingPermissionRefresh = false
        pendingActivation = false
        stopPermissionPolling()
    }

    func stopPermissionPolling() {
        permissionPollingTask?.cancel()
        permissionPollingTask = nil
    }
}
