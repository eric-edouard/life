import LifeNavigation
import LifeReadState
import LifeTransport
import LifeUI
import LifeWire
import StoreKit
import SwiftUI
import UIKit

/// Single unified phone-first Updates page (`SettingsPath.updates`, Variant B pick of 26 Dec 2026).
/// Holds the live status, 3-step progress, clean release notes, computer/phone visuals, and update switches in one place.
struct UpdatesPage: View {
    @Environment(LifeStore.self) private var life
    @Environment(HostUpdates.self) private var updates
    @Environment(ReadStore<SettingsView>.self) private var settings
    @Environment(OutsideThreadDoor.self) private var door: OutsideThreadDoor?
    @Environment(\.scenePhase) private var scenePhase
    @Environment(\.openURL) private var openURL
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var expandedNotes = false
    @State private var distributionChannel: DistributionChannel = .unknown

    /// Where this app came from, only as StoreKit verified it.
    enum DistributionChannel {
        case appStore
        case testFlight
        case unknown

        static func read() async -> Self {
            do {
                guard case .verified(let app) = try await AppTransaction.shared else { return .unknown }
                return app.environment == .sandbox ? .testFlight : .appStore
            } catch {
                return .unknown
            }
        }
    }

    private var isPhoneOffline: Bool { !life.hasPath }
    private var installedBuild: String? {
        Bundle.main.object(forInfoDictionaryKey: "CFBundleVersion") as? String
    }

    private var phoneStoreTitle: String? {
        distributionChannel == .testFlight ? "Open TestFlight" : nil
    }

    private var phoneStoreURL: URL? {
        distributionChannel == .testFlight ? URL(string: "itms-beta://") : nil
    }

    private var phoneStoreInstruction: String {
        if let instruction = DestinationCopy.updateInstruction { return instruction }
        return switch distributionChannel {
        case .testFlight:
            "Choose Life in TestFlight, then tap Update. Open Life again when it finishes."
        case .appStore:
            "Open the App Store, find Life, and tap Update. Open Life again when it finishes."
        case .unknown:
            "Open TestFlight or the App Store to update Life, then open Life again when it finishes."
        }
    }

    private var isWaitingOverFiveMinutes: Bool {
        guard updates.status?.phase == .waiting, let since = updates.waitingSince else { return false }
        return Date().timeIntervalSince(since) >= 300
    }

    private var isWaitingNeedsPerson: Bool {
        guard updates.status?.phase == .waiting else { return false }
        return updates.status?.reason == "ownerStep" || updates.status?.reason == "recoveryKey"
    }

    var body: some View {
        SettingsScroll(spacing: Metrics.Spacing.xl) {
            VStack(alignment: .leading, spacing: Metrics.Spacing.l) {
                if let eyebrow = stepEyebrow {
                    Text(eyebrow)
                        .font(.line)
                        .foregroundStyle(Palette.muted)
                }

                VStack(alignment: .leading, spacing: Metrics.Spacing.s) {
                    HStack(spacing: Metrics.Spacing.s) {
                        if showCompleteCheckmark {
                            Glyph(.tick, size: 22).foregroundStyle(Palette.ok)
                        } else if (!updates.hasLoaded && !isPhoneOffline) || updates.checkingNow
                            || (updates.isInProgress && updates.currentStep == nil && !updates.isSilentTenMinutes())
                        {
                            Spinner(size: .small)
                        }
                        Text(headline)
                            .font(.profileName)
                            .foregroundStyle(Palette.fg)
                            .fixedSize(horizontal: false, vertical: true)
                    }
                    .onChange(of: updates.needsRecoveryAttention) { _, needs in
                        if !needs && !updates.isInProgress && updates.status != nil { life.clearUiFailure("updates") }
                    }
                    Text(supportingCopy)
                        .font(.threadBody)
                        .foregroundStyle(
                            (updates.needsRecoveryAttention && !isDataSafe) || isWaitingNeedsPerson
                                ? Palette.flag : Palette.muted
                        )
                        .fixedSize(horizontal: false, vertical: true)

                    if let notice = updates.notice, !notice.isEmpty, notice != supportingCopy {
                        Text(notice)
                            .font(.line)
                            .foregroundStyle(Palette.muted)
                            .fixedSize(horizontal: false, vertical: true)
                    }

                    if let last = supersededFailure {
                        VStack(alignment: .leading, spacing: Metrics.Spacing.xs) {
                            Text(last.copy.headline)
                                .font(.rowTitle)
                                .foregroundStyle(Palette.flag)
                            Text(last.copy.detail)
                                .font(.line)
                                .foregroundStyle(Palette.muted)
                                .fixedSize(horizontal: false, vertical: true)
                        }
                        .padding(.top, Metrics.Spacing.xs)
                    }
                }

                progressSection
                tenMinuteChecksSection
                computerStepsSection
                releaseNotesSection
                devicesAndSwitchesSection
            }
            .frame(maxWidth: .infinity, alignment: .leading)
        }
        .safeAreaBar(edge: .bottom, spacing: Metrics.Spacing.s) {
            actionBar
                .padding(.horizontal, Metrics.gutter)
                .padding(.vertical, Metrics.Spacing.s)
        }
        .navigationTitle("Updates")
        .navigationBarTitleDisplayMode(.inline)
        .onAppear {
            updates.markCompletedVisited()
        }
        .onChange(of: displayedFailureKey, initial: true) { _, key in
            if let key { updates.markFailureSeen(key) }
        }
        .task(id: life.pairedLife) { await followWhileOpen() }
        .task {
            distributionChannel = await DistributionChannel.read()
        }
        .onChange(of: headline) { _, next in
            UIAccessibility.post(notification: .announcement, argument: next)
        }
    }

    private var supersededFailure: HostUpdates.ActiveFailure? {
        guard let failure = updates.renderedFailure(hasNetwork: !isPhoneOffline), !failure.isLive else { return nil }
        return failure
    }

    /// Visibility-gated acknowledgement: acknowledges the displayed failure ONLY when the app is active,
    /// UpdatesPage is visibly in front, and failure copy is actually rendered.
    private var displayedFailureKey: String? {
        updates.displayedFailureKey(
            hasNetwork: !isPhoneOffline,
            isActiveScene: scenePhase == .active,
            isInFront: door?.isHostUpdatesInFront == true)
    }

    private var stepEyebrow: String? {
        if updates.isTwoDeviceStepTwo { return "Step 2 of 2" }
        switch updates.coordination {
        case .computerFirst, .phoneFirst:
            return "Step 1 of 2"
        default:
            return nil
        }
    }

    private var showCompleteCheckmark: Bool {
        if !updates.hasLoaded || updates.isInProgress || updates.checkingNow || updates.needsRecoveryAttention {
            return false
        }
        if updates.status?.phase == .updated && !updates.needsPhoneUpdate { return true }
        return updates.isConfirmedUpToDate
    }

    /// Three calm steps: Download, Install and restart, Check your data.
    private var threeStepIndex: Int? {
        guard let step = updates.currentStep else { return nil }
        switch step {
        case .download: return 0
        case .install: return 1
        case .data, .check: return 2
        }
    }

    private var headline: String {
        if updates.checkingNow || (!updates.hasLoaded && !isPhoneOffline) { return "Checking for updates" }
        if updates.sending { return "Updating your computer" }

        if isPhoneOffline && updates.isInProgress { return "Your \(DestinationCopy.device) is offline" }
        if updates.isInProgress {
            if updates.isSilentTenMinutes() { return "Your computer hasn’t come back" }
            if updates.isSilentThreeMinutes() { return "Still updating" }
            if updates.isWaitingForClickOnMac { return "One click left on your computer" }
            if isWaitingNeedsPerson { return "Your computer needs you" }
            if isWaitingOverFiveMinutes { return "Still waiting for Life" }
            return "Updating your computer"
        }

        if updates.needsRecoveryAttention, let failure = updates.activeFailure {
            return failure.copy.headline
        }

        if updates.phoneHandoffUnfinished(installedBuild: installedBuild) {
            return "The update hasn’t finished yet"
        }

        if updates.status?.phase == .updated {
            if updates.needsPhoneUpdate { return "Your computer is done" }
            if updates.phone?.advice == .updateComputer { return "Update your computer to reconnect Life" }
            return "Life is updated"
        }

        switch updates.coordination {
        case .phoneFirst:
            return "Updates for both devices"
        case .phoneOnly:
            return updates.phone?.advice == .updatePhone
                ? "Update this \(DestinationCopy.device) to reconnect Life"
                : "Update Life on this \(DestinationCopy.device)"
        case .computerFirst:
            if let target = updates.status?.target { return "Life \(target) is ready" }
            return "Update your computer first"
        case .computerOnly:
            if updates.phone?.advice == .updateComputer {
                return "Update your computer to reconnect Life"
            }
            if updates.isAcceptedOnComputerOnly, let target = updates.status?.target {
                return "Life \(target) is ready at your computer"
            }
            if let target = updates.status?.target { return "Life \(target) is ready" }
            return "Update Life on your computer"
        case .checking:
            return "Checking for updates"
        case .upToDate:
            if updates.manualCheckState == .unconfirmed { return "Couldn’t check for updates" }
            return updates.isConfirmedUpToDate ? "Life is up to date" : "Checking for updates"
        }
    }

    /// Good news about his data is never drawn as an alarm; the headline already says what went wrong.
    private var isDataSafe: Bool {
        updates.activeFailure?.copy.isDataSafe == true
    }

    private var supportingCopy: String {
        if updates.checkingNow || (!updates.hasLoaded && !isPhoneOffline) { return "This takes a few seconds." }
        if updates.sending { return "Waiting for your computer to confirm." }

        if updates.isInProgress {
            if isPhoneOffline {
                return "Life checks again once your \(DestinationCopy.device) is back online."
            }
            if updates.isSilentTenMinutes() {
                return "The update may still be running."
            }
            if updates.isSilentThreeMinutes() {
                return "This is taking longer than usual. Leave your computer on."
            }
            let disconnect = updates.disconnectStage(isPhoneOffline: isPhoneOffline)
            if disconnect != .connected {
                return "Life is restarting there. This \(DestinationCopy.phone) reconnects by itself."
            }
            switch updates.status?.phase {
            case .downloading:
                return "You can leave this page. Life keeps going."
            case .waiting:
                if updates.isWaitingForClickOnMac {
                    return "Choose Install and Relaunch there."
                }
                if updates.status?.stage == "preparing" {
                    return "Getting ready."
                }
                return waitingCopy(for: updates.status?.reason, since: updates.waitingSince)
            case .installing:
                return "Life is restarting there. This \(DestinationCopy.phone) reconnects by itself."
            case .checking:
                switch updates.lastKnownStage {
                case "preparing": return "Getting ready."
                case "backingUp": return "Copying your data first, to be safe."
                case "restarting":
                    return "Life is restarting there. This \(DestinationCopy.phone) reconnects by itself."
                case "migrating": return "Updating your data. Keep your computer on."
                default: return "Making sure everything works."
                }
            default:
                return "You can leave this page. Life keeps going."
            }
        }

        if updates.needsRecoveryAttention, let failure = updates.activeFailure {
            return failure.copy.detail
        }

        if updates.phoneHandoffUnfinished(installedBuild: installedBuild) {
            return "If you don’t see Update, it may still be reaching your \(DestinationCopy.device)."
        }

        if updates.status?.phase == .updated {
            if updates.needsPhoneUpdate {
                return "Now update Life on this \(DestinationCopy.device). \(phoneStoreInstruction)"
            }
            if updates.phone?.advice == .updateComputer {
                return "Open Life on your computer to finish updating."
            }
            if let version = updates.status?.current {
                let verified = updates.status?.dataState == "verified"
                return verified
                    ? "Your computer has Life \(version), and your data was checked."
                    : "Your computer has Life \(version)."
            }
            return "Life is up to date on both devices."
        }

        switch updates.coordination {
        case .phoneFirst:
            return updates.canChoose
                ? "You can update your computer here. \(phoneStoreInstruction)" : phoneStoreInstruction
        case .phoneOnly:
            return phoneStoreInstruction
        case .computerFirst:
            return "First your computer, then this \(DestinationCopy.device)."
        case .computerOnly:
            if updates.isAcceptedOnComputerOnly {
                return "This one has to be installed there."
            }
            return "Life stops for a few minutes while your computer updates."
        case .checking:
            return "This takes a few seconds."
        case .upToDate:
            if updates.manualCheckState == .unconfirmed {
                return "Life on your computer didn’t finish checking yet. Try again in a moment."
            }
            if updates.isConfirmedUpToDate {
                let version =
                    updates.lastVersion.map { "Your computer has Life \($0)." } ?? "Your computer is up to date."
                if let checked = lastCheckedCopy {
                    return "\(version) \(checked)"
                }
                return version
            }
            return "This takes a few seconds."
        }
    }

    private func waitingCopy(for reason: String?, since: Date?) -> String {
        switch reason {
        case "ownerStep":
            return "Your computer has a step waiting for you."
        case "recoveryKey":
            return "Save your recovery key on your computer first."
        default:
            break
        }
        if let since, Date().timeIntervalSince(since) >= 300 {
            let mins = max(5, Int(Date().timeIntervalSince(since) / 60))
            let activity: String =
                switch reason {
                case "nightly": "updating your memory"
                case "import": "bringing in your older messages"
                case "voice": "finishing with a recording"
                default: "finishing its current work"
                }
            return
                "It is \(activity), and started \(mins) minutes ago. The update is downloaded and goes in right after."
        }
        let first: String =
            switch reason {
            case "nightly": "Life is updating your memory first"
            case "import": "Life is bringing in your older messages first"
            case "voice": "Life is finishing with a recording first"
            default: "Life is finishing its current work first"
            }
        return "Downloaded. \(first), then it restarts by itself."
    }

    private var lastCheckedCopy: String? {
        guard let ms = updates.status?.lastCheckedAt, ms > 0 else { return nil }
        let date = Date(timeIntervalSince1970: Double(ms) / 1000.0)
        let cal = Calendar.autoupdatingCurrent
        let time = date.formatted(date: .omitted, time: .shortened)
        if cal.isDateInToday(date) {
            return "Checked today at \(time)."
        }
        let day = date.formatted(.dateTime.weekday(.abbreviated))
        return "Checked \(day) at \(time)."
    }

    /// Three calm steps, plus an honest byte progress bar ONLY while downloading bytes.
    @ViewBuilder private var progressSection: some View {
        if let stepIndex = threeStepIndex, !updates.isSilentTenMinutes() {
            VStack(alignment: .leading, spacing: Metrics.Spacing.l) {
                if updates.status?.phase == .downloading, let progress = updates.lastKnownProgress,
                    progress.unit == .bytes, let fraction = progress.fraction
                {
                    VStack(alignment: .leading, spacing: Metrics.Spacing.s) {
                        ProgressView(value: fraction)
                            .tint(Palette.fg)
                            .animation(reduceMotion ? nil : .linear(duration: 0.4), value: fraction)
                        Text("\(Int((fraction * 100).rounded()))% downloaded")
                            .font(.line)
                            .monospacedDigit()
                            .foregroundStyle(Palette.muted)
                    }
                    .accessibilityElement(children: .combine)
                }
                CheckLines(
                    lines: CheckLine.lines(
                        "update", ["Download", "Install and restart", "Check your data"],
                        passed: stepIndex, failedAt: nil,
                        isRunning: !updates.isWaitingForClickOnMac && !isWaitingNeedsPerson))
            }
        }
    }

    /// Three calm checks once silent for 10 minutes.
    @ViewBuilder private var tenMinuteChecksSection: some View {
        if updates.isInProgress && updates.isSilentTenMinutes() {
            VStack(alignment: .leading, spacing: Metrics.Spacing.s) {
                ForEach(
                    ["Is your computer on and awake?", "Is it online?", "Is Life open there?"], id: \.self
                ) { line in
                    Text(line)
                        .font(.body15)
                        .foregroundStyle(Palette.fg)
                        .fixedSize(horizontal: false, vertical: true)
                }
            }
        }
    }

    /// The exact clicks, while an update can only be accepted on the computer.
    @ViewBuilder private var computerStepsSection: some View {
        if updates.isAcceptedOnComputerOnly {
            VStack(alignment: .leading, spacing: Metrics.Spacing.m) {
                ForEach(Array(computerSteps.enumerated()), id: \.offset) { index, words in
                    HStack(alignment: .firstTextBaseline, spacing: Metrics.Spacing.m) {
                        Text("\(index + 1)")
                            .font(.monoTime)
                            .foregroundStyle(Palette.muted)
                            .frame(width: Metrics.pie, alignment: .center)
                        Text(words)
                            .font(.body15)
                            .foregroundStyle(Palette.fg)
                            .fixedSize(horizontal: false, vertical: true)
                    }
                    .accessibilityElement(children: .combine)
                }
            }
        }
    }

    private var computerSteps: [String] {
        updates.status?.platform == .windows
            ? [
                "Click Life’s L by the clock.", "Choose the update.",
                "Leave your computer on while Life restarts.",
            ]
            : [
                "Click Life’s L in the menu bar.", "Choose Update available…",
                "Choose Install and Relaunch.",
            ]
    }

    /// Clean plain-language release notes (3 lines + "Show N more" + "All changes"), zero raw Markdown noise.
    @ViewBuilder private var releaseNotesSection: some View {
        if let status = updates.status, let notes = status.notes, !notes.isEmpty,
            status.target != nil, !updates.isInProgress, !updates.needsRecoveryAttention
        {
            let lines = Self.cleanNoteLines(notes)
            if !lines.isEmpty {
                let shown = expandedNotes ? lines : Array(lines.prefix(3))
                let extraCount = max(0, lines.count - 3)
                VStack(alignment: .leading, spacing: Metrics.Spacing.s) {
                    Text("What’s new")
                        .font(.rowTitle)
                        .foregroundStyle(Palette.fg)
                    VStack(alignment: .leading, spacing: Metrics.Spacing.xs) {
                        ForEach(Array(shown.enumerated()), id: \.offset) { _, line in
                            Text(verbatim: line)
                                .font(.line)
                                .foregroundStyle(Palette.muted)
                                .fixedSize(horizontal: false, vertical: true)
                                .textSelection(.enabled)
                        }
                    }
                    HStack(spacing: Metrics.Spacing.m) {
                        if extraCount > 0 {
                            ActionPill(
                                title: expandedNotes ? "Show less" : "Show \(extraCount) more", isFilled: false
                            ) {
                                expandedNotes.toggle()
                            }
                        }
                        if let releasesURL = URL(string: "https://github.com/eric-edouard/life/releases") {
                            Button {
                                openURL(releasesURL)
                            } label: {
                                Text("All changes\u{2060}\u{200A}\u{2197}")
                                    .font(.line)
                                    .foregroundStyle(Palette.ai)
                            }
                            .buttonStyle(.plain)
                        }
                    }
                }
            }
        }
    }

    /// Strips raw Markdown headings, list bullets, bold markers, and inline code backticks into calm plain lines.
    static func cleanNoteLines(_ raw: String) -> [String] {
        raw.prefix(2000)
            .split(whereSeparator: \.isNewline)
            .map { line -> String in
                var s = line.trimmingCharacters(in: .whitespaces)
                while s.hasPrefix("#") { s.removeFirst() }
                s = s.trimmingCharacters(in: .whitespaces)
                if s.hasPrefix("- ") || s.hasPrefix("* ") || s.hasPrefix("• ") {
                    s = String(s.dropFirst(2)).trimmingCharacters(in: .whitespaces)
                }
                s = s.replacingOccurrences(of: "**", with: "")
                s = s.replacingOccurrences(of: "__", with: "")
                s = s.replacingOccurrences(of: "`", with: "")
                return s
            }
            .filter { !$0.isEmpty }
    }

    /// Friendly short version for the phone glyph (never raw build stamps like `20261227.0234`).
    private var friendlyPhoneVersion: String? {
        if let short = Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String,
            !short.isEmpty
        {
            return short
        }
        return installedBuild
    }

    /// Unified device versions and update switches (Pick #5: device pictures stay visible during an update).
    @ViewBuilder private var devicesAndSwitchesSection: some View {
        VStack(alignment: .leading, spacing: Metrics.Spacing.m) {
            UpdateDevicePair(
                computerVersion: updates.lastVersion,
                computerState: updates.isInProgress
                    ? "Updating…"
                    : updates.isConfirmedUpToDate
                        ? "Up to date"
                        : updates.needsRecoveryAttention
                            ? nil : updates.status?.target.map { "\($0) ready" },
                phoneVersion: friendlyPhoneVersion,
                phoneState: updates.needsPhoneUpdate
                    ? (updates.phone?.pilotBuild.map { "\($0) ready" } ?? "Update available")
                    : (updates.isConfirmedUpToDate ? "Up to date" : nil))
            if let sat = updates.status?.satellite {
                SatelliteUpdateRow(satellite: sat)
            }
            VStack(alignment: .leading, spacing: Metrics.Spacing.zero) {
                if let checks = settings.value?.setting("updateChecks") {
                    SettingsLiveSwitch(setting: checks, title: "Check for Life updates")
                }
                if let programs = settings.value?.setting("agentService.autoUpdateProviders") {
                    SettingsLiveSwitch(setting: programs, title: "Update agent programs")
                }
            }
        }
        .padding(.top, Metrics.Spacing.m)
    }

    @ViewBuilder private var actionBar: some View {
        if let paired = life.pairedLife, let exchange = life.hostExchange {
            VStack(spacing: Metrics.Spacing.s) {
                if updates.isInProgress {
                    if isWaitingOverFiveMinutes, updates.canCancel, let status = updates.status {
                        ActionPill(title: "Not now", isFilled: false) {
                            Task { await updates.choose(.cancel, status: status, for: paired, exchange: exchange) }
                        }
                        .disabled(isPhoneOffline)
                    } else if updates.isSilentTenMinutes() {
                        ActionPill(title: "Check again", isFilled: false) { passiveRefresh() }
                            .disabled(isPhoneOffline)
                    }
                } else if updates.needsRecoveryAttention, let status = updates.status {
                    if !updates.isPuttingOff {
                        if updates.canRecover, status.supports("retry") {
                            ActionPill(title: "Try again") {
                                life.reportUiFailure("updates", action: "retry")
                                Task { await updates.choose(.retry, status: status, for: paired, exchange: exchange) }
                            }
                            .onAppear { life.reportUiFailure("updates", action: "shown") }
                            .disabled(isPhoneOffline)
                        } else {
                            ActionPill(title: "Check for updates") { explicitCheck() }
                                .disabled(updates.checkingNow || isPhoneOffline)
                        }
                        if updates.canRecover, status.supports("skip") {
                            ActionPill(title: "Skip this version", isFilled: false) {
                                Task { await updates.choose(.skip, status: status, for: paired, exchange: exchange) }
                            }
                            .disabled(isPhoneOffline)
                        }
                    }
                } else {
                    let showPhone =
                        updates.coordination == .phoneFirst || updates.coordination == .phoneOnly
                        || updates.isTwoDeviceStepTwo
                    if showPhone, let title = phoneStoreTitle, let url = phoneStoreURL {
                        ActionPill(title: title) {
                            updates.markPhoneHandoffOpened(expectedBuild: updates.phone?.pilotBuild)
                            openURL(url)
                        }
                    }
                    if updates.canChoose, let status = updates.status {
                        let buttonTitle =
                            updates.coordination == .computerOnly ? "Update" : "Update computer"
                        ActionPill(title: buttonTitle, isFilled: !showPhone || phoneStoreURL == nil) {
                            Task { await updates.choose(.update, status: status, for: paired, exchange: exchange) }
                        }
                        .disabled(isPhoneOffline)
                        if !showPhone, status.deferred != true {
                            ActionPill(title: UICopy.later, isFilled: false) {
                                Task { await updates.choose(.later, status: status, for: paired, exchange: exchange) }
                            }
                            .disabled(isPhoneOffline)
                        }
                    } else {
                        ActionPill(
                            title: "Check for updates",
                            isFilled: false
                        ) { explicitCheck() }
                        .disabled(updates.checkingNow || isPhoneOffline)
                    }
                }
            }
            .frame(maxWidth: .infinity)
        }
    }

    private func followWhileOpen() async {
        guard let paired = life.pairedLife, let exchange = life.hostExchange else { return }
        while !Task.isCancelled {
            await updates.refreshNow(for: paired, exchange: exchange)
            do { try await Task.sleep(for: .seconds(5)) } catch { return }
        }
    }

    private func passiveRefresh() {
        guard let paired = life.pairedLife, let exchange = life.hostExchange else { return }
        Task { await updates.refreshNow(for: paired, exchange: exchange) }
    }

    private func explicitCheck() {
        guard let paired = life.pairedLife, let exchange = life.hostExchange else { return }
        Task { await updates.checkNow(for: paired, exchange: exchange) }
    }
}

/// Computer and phone side by side on the unified Updates page.
private struct UpdateDevicePair: View {
    let computerVersion: String?
    let computerState: String?
    let phoneVersion: String?
    let phoneState: String?
    @Environment(\.dynamicTypeSize) private var size

    var body: some View {
        let layout =
            size.isAccessibilitySize
            ? AnyLayout(VStackLayout(spacing: Metrics.Spacing.l))
            : AnyLayout(HStackLayout(alignment: .top, spacing: Metrics.Spacing.row))
        layout {
            deviceCell(name: "Computer", version: computerVersion, state: computerState) {
                LaptopPicture().frame(width: Metrics.Settings.updateLaptop)
            }
            deviceCell(name: "Phone", version: phoneVersion, state: phoneState) {
                HandsetPicture().frame(height: Metrics.Settings.updateHandset)
            }
        }
        .padding(.vertical, Metrics.Spacing.s)
    }

    private func deviceCell<Picture: View>(
        name: String, version: String?, state: String?, @ViewBuilder picture: () -> Picture
    ) -> some View {
        VStack(spacing: Metrics.Spacing.s) {
            picture().frame(height: Metrics.Settings.updatePicture, alignment: .bottom)
                .accessibilityHidden(true)
            VStack(spacing: Metrics.Spacing.xs) {
                Text(version ?? "Unknown").font(.settingsFigure).foregroundStyle(Palette.fg)
                    .accessibleLineLimit().minimumScaleFactor(0.5)
                if let state {
                    Text(state).font(.line).foregroundStyle(Palette.muted)
                        .fixedSize(horizontal: false, vertical: true)
                }
            }
            .multilineTextAlignment(.center)
            .accessibilityElement(children: .ignore)
            .accessibilityLabel(name)
            .accessibilityValue([version.map { "Version \($0)" }, state].compactMap(\.self).joined(separator: ". "))
        }
        .frame(maxWidth: .infinity)
    }
}

/// Quiet secondary row for a paired helper computer (Variant A: hidden completely for 1-Mac 1-phone users).
private struct SatelliteUpdateRow: View {
    let satellite: HostUpdate.Satellite

    private var needsClick: Bool {
        satellite.state == "awake" && satellite.updateState == "needsClick"
    }
    private var isAsleepOrOffline: Bool {
        satellite.state == "asleep" || satellite.state == "offline" || satellite.state == "never_seen"
    }
    private var isPaused: Bool { satellite.state == "paused" }
    private var computerShape: ComputerShape {
        let shape = satellite.hostComputer?.shape ?? satellite.shape
        if shape == "mini" {
            return .mini(hasScreen: satellite.hostComputer?.hasScreen != false)
        }
        return .laptop
    }

    private var detail: String {
        switch satellite.state {
        case "never_seen": return "Waiting for helper"
        case "offline": return "Offline"
        case "asleep": return "Asleep"
        case "paused": return "Paused"
        case "updating": return "Updating…"
        default:
            if needsClick { return "Needs a click there" }
            if let version = satellite.version { return "Life \(version)" }
            return "Connected"
        }
    }

    var body: some View {
        HStack(spacing: Metrics.Spacing.m) {
            // Pick #2: Life's L appears only on the main computer; helper screen is lit but blank.
            LaptopPicture(
                screen: isAsleepOrOffline ? .dark : .blank,
                shape: computerShape,
                isShutLid: computerShape == .laptop && isAsleepOrOffline,
                isPaused: isPaused,
                isDimmed: computerShape != .laptop && isAsleepOrOffline
            )
            .frame(width: 38)
            .accessibilityHidden(true)
            VStack(alignment: .leading, spacing: 2) {
                Text(satellite.name)
                    .font(.rowTitle)
                    .foregroundStyle(Palette.fg)
                Text(detail)
                    .font(.line)
                    .foregroundStyle(needsClick ? Palette.flag : Palette.muted)
            }
            Spacer(minLength: Metrics.Spacing.s)
        }
        .padding(.vertical, Metrics.Spacing.xs)
        .accessibilityElement(children: .combine)
    }
}

/// Top-of-Settings Update card on iPhone (matching Android's UpdateRow).
struct SettingsUpdateCard: View {
    let updates: HostUpdates
    let life: LifeStore
    let openUpdates: () -> Void

    static func noticeTitle(for updates: HostUpdates) -> String? {
        if updates.isInProgress { return "Updating your computer" }
        if updates.needsRecoveryAttention { return "Update needs attention" }
        if updates.hasComputerUpdateAvailable {
            if let target = updates.status?.target { return "Life \(target) is ready" }
            return "Update available"
        }
        if updates.needsPhoneUpdate { return "Update Life on this \(DestinationCopy.device)" }
        return nil
    }

    private var title: String {
        Self.noticeTitle(for: updates) ?? "Update available"
    }

    private var detail: String {
        if updates.isInProgress { return "Life restarts there and comes back by itself." }
        if updates.needsRecoveryAttention { return "Open Updates to see what happened." }
        if updates.canChoose { return "On your computer. Life restarts for a few minutes." }
        if updates.needsPhoneUpdate { return "On this \(DestinationCopy.device)." }
        return "On your computer."
    }

    var body: some View {
        VStack(alignment: .leading, spacing: Metrics.Spacing.m) {
            Button(action: openUpdates) {
                VStack(alignment: .leading, spacing: Metrics.Spacing.xs) {
                    Text(title)
                        .font(.rowTitle)
                        .foregroundStyle(updates.needsRecoveryAttention ? Palette.flag : Palette.fg)
                    Text(detail)
                        .font(.line)
                        .foregroundStyle(Palette.muted)
                        .fixedSize(horizontal: false, vertical: true)
                }
                .frame(maxWidth: .infinity, alignment: .leading)
                .contentShape(.rect)
            }
            .buttonStyle(.plain)

            if updates.canChoose, let status = updates.status, let paired = life.pairedLife,
                let exchange = life.hostExchange
            {
                HStack(spacing: Metrics.Spacing.s) {
                    ActionPill(title: "Update") {
                        choose(.update, status: status, paired: paired, exchange: exchange)
                    }
                    if status.deferred != true {
                        ActionPill(title: UICopy.later, isFilled: false) {
                            choose(.later, status: status, paired: paired, exchange: exchange)
                        }
                    }
                }
            } else {
                ActionPill(title: updates.needsRecoveryAttention ? "Review" : "Open", isFilled: false) {
                    openUpdates()
                }
            }
        }
        .padding(Metrics.Spacing.l)
        .background(Palette.tile, in: .rect(cornerRadius: Metrics.Settings.tileRadius))
    }

    private func choose(
        _ action: HostUpdate.Action, status: HostUpdate, paired: PairedLife, exchange: @escaping HostUpdates.Exchange
    ) {
        Task { await updates.choose(action, status: status, for: paired, exchange: exchange) }
    }
}

/// Variant B in-chat update row bound to live `HostUpdates` state (26 Dec 2026 pick).
struct HostUpdateThreadRow: View {
    let target: String
    @Environment(HostUpdates.self) private var updates
    @Environment(LifeStore.self) private var life
    @Environment(OutsideThreadDoor.self) private var door

    private var rowState: HostUpdates.ThreadRowState {
        updates.threadRowState(for: target)
    }

    private var runningLine: String {
        if updates.isSilentTenMinutes() { return "Your computer hasn’t come back" }
        if updates.isSilentThreeMinutes() { return "Still updating…" }
        switch updates.status?.phase {
        case .downloading:
            if let p = updates.status?.progress, p.unit == .bytes, let f = p.fraction {
                return "Downloading \(Int((f * 100).rounded()))%"
            }
            return "Downloading…"
        case .waiting:
            switch updates.status?.reason {
            case "nightly": return "Waiting, updating your memory first…"
            case "import": return "Waiting, bringing in older messages…"
            case "voice": return "Waiting, finishing a recording…"
            case "ownerStep", "recoveryKey": return "Needs you on your computer"
            default: return "Waiting to restart…"
            }
        case .installing: return "Restarting your computer…"
        case .checking: return "Checking your data…"
        default: return "Updating your computer…"
        }
    }

    var body: some View {
        switch rowState {
        case .hidden:
            EmptyView()
        case .settled:
            HStack(spacing: Metrics.Spacing.s) {
                Glyph(.tick, size: 16).foregroundStyle(Palette.ok)
                Text("Updated to Life \(target)")
                    .font(.line)
                    .foregroundStyle(Palette.muted)
            }
            .padding(.vertical, Metrics.Spacing.xs)
        case .running:
            Button {
                door.openSettings(.updates, zoom: .system)
            } label: {
                HStack(spacing: Metrics.Spacing.s) {
                    Spinner(size: .small)
                    VStack(alignment: .leading, spacing: 2) {
                        Text("Updating to Life \(target)")
                            .font(.rowTitle)
                            .foregroundStyle(Palette.fg)
                        Text(runningLine)
                            .font(.line)
                            .foregroundStyle(Palette.muted)
                    }
                    Spacer(minLength: Metrics.Spacing.s)
                }
                .padding(.vertical, Metrics.Spacing.xs)
                .contentShape(.rect)
            }
            .buttonStyle(.plain)
        case .ready(let canStart):
            VStack(alignment: .leading, spacing: Metrics.Spacing.s) {
                Text("Life \(target) is ready")
                    .font(.rowTitle)
                    .foregroundStyle(Palette.fg)
                Text("Life restarts for a few minutes while your computer updates.")
                    .font(.line)
                    .foregroundStyle(Palette.muted)
                    .fixedSize(horizontal: false, vertical: true)
                HStack(spacing: Metrics.Spacing.m) {
                    if canStart, let status = updates.status, let paired = life.pairedLife,
                        let exchange = life.hostExchange
                    {
                        ActionPill(title: "Update") {
                            startUpdate(status: status, paired: paired, exchange: exchange)
                        }
                        .disabled(!life.hasPath)
                    }
                    Button {
                        door.openSettings(.updates, zoom: .system)
                    } label: {
                        Text("See what’s new\u{2060}\u{200A}\u{2197}")
                            .font(.line)
                            .foregroundStyle(Palette.ai)
                    }
                    .buttonStyle(.plain)
                }
            }
            .padding(.vertical, Metrics.Spacing.xs)
        case .failed(let canRetry):
            let copy = updates.activeFailure?.copy
            VStack(alignment: .leading, spacing: Metrics.Spacing.s) {
                Text(copy?.headline ?? "The update stopped")
                    .font(.rowTitle)
                    .foregroundStyle(Palette.flag)
                Text(copy?.detail ?? "Open Updates to see what happened.")
                    .font(.line)
                    .foregroundStyle(Palette.muted)
                    .fixedSize(horizontal: false, vertical: true)
                HStack(spacing: Metrics.Spacing.m) {
                    if canRetry, let status = updates.status, let paired = life.pairedLife,
                        let exchange = life.hostExchange
                    {
                        ActionPill(title: "Try again") {
                            retryUpdate(status: status, paired: paired, exchange: exchange)
                        }
                        .disabled(!life.hasPath)
                        Button {
                            door.openSettings(.updates, zoom: .system)
                        } label: {
                            Text("See details\u{2060}\u{200A}\u{2197}")
                                .font(.line)
                                .foregroundStyle(Palette.ai)
                        }
                        .buttonStyle(.plain)
                    } else {
                        ActionPill(title: "Open", isFilled: false) {
                            door.openSettings(.updates, zoom: .system)
                        }
                    }
                }
            }
            .padding(.vertical, Metrics.Spacing.xs)
        }
    }

    private func startUpdate(status: HostUpdate, paired: PairedLife, exchange: @escaping HostUpdates.Exchange) {
        Task { await updates.choose(.update, status: status, for: paired, exchange: exchange) }
    }

    private func retryUpdate(status: HostUpdate, paired: PairedLife, exchange: @escaping HostUpdates.Exchange) {
        life.reportUiFailure("updates", action: "retry")
        Task { await updates.choose(.retry, status: status, for: paired, exchange: exchange) }
    }
}
