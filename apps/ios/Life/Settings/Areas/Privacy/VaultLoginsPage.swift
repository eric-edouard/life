import LifeActions
import LifeThreadState
import LifeUI
import MacLink
import SwiftUI

/// Saved logins on this device: locked plates with exact row geometry unlock in place on Face ID, with instant search
/// over pre-folded strings, lazy rendering for 300+ logins, and height-holding deletes.
struct VaultLoginsPage: View {
    nonisolated private struct PreparedLogin: Identifiable, Sendable {
        let login: SavedLogin
        let folded: String
        var id: String { login.id }
    }

    @Environment(VaultSummary.self) private var summary
    @Environment(LifeSettingsActions.self) private var settingsActions
    @Environment(OutsideThreadDoor.self) private var door
    @Environment(\.scenePhase) private var scenePhase
    @Environment(\.dynamicTypeSize) private var dynamicTypeSize
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    @State private var method = InlineFaceID.Method.passcode
    @State private var prepared: [PreparedLogin]?
    @State private var visit = VaultLoginVisit()
    private var isOpen: Bool { visit.opened != nil }
    private var isUnlocking: Bool { visit.checking != nil }
    @State private var showBusySpinner = false
    @State private var query = ""
    @State private var deletedIDs: Set<String> = []
    @State private var deleteFailures: [String: String] = [:]
    @State private var statusLine: String?
    @State private var scope = UUID()
    @FocusState private var isSearchFocused: Bool
    @AccessibilityFocusState private var focusedRowID: String?

    @ScaledMetric(relativeTo: .body) private var plateHeight: CGFloat = 36
    @ScaledMetric(relativeTo: .body) private var barHeight: CGFloat = 10
    private static let plateBarWidths: [CGFloat] = [0.56, 0.38, 0.50, 0.44]

    private var lockedCount: Int {
        prepared?.count ?? summary.logins.value ?? 0
    }

    private var isPasscodeMissing: Bool { !summary.hasPasscode }
    private var isReadFailed: Bool { !isPasscodeMissing && prepared == nil && summary.logins.isFailed }
    private var isUnread: Bool { !isPasscodeMissing && prepared == nil && summary.logins.isUnread }
    private var isEmpty: Bool { !isPasscodeMissing && !isReadFailed && !isUnread && lockedCount == 0 }

    private var visibleLogins: [PreparedLogin] {
        guard let prepared else { return [] }
        let needle = query.trimmingCharacters(in: .whitespacesAndNewlines)
            .folding(options: [.caseInsensitive, .diacriticInsensitive], locale: .current)
        guard !needle.isEmpty else { return prepared }
        return prepared.filter { !deletedIDs.contains($0.id) && $0.folded.contains(needle) }
    }

    var body: some View {
        SettingsPageScaffold(
            title: "Logins",
            question: "Life asks before it uses one.",
            ask: .security
        ) {
            actionPair
                .stands(as: "vault.logins.actions")
                .padding(.bottom, Metrics.Spacing.m)

            if isPasscodeMissing {
                noPasscodeView
            } else if isReadFailed {
                readFailedView
            } else if isEmpty {
                Text("None yet. You can also tap Save login when Life asks you to sign in.")
                    .font(.body15)
                    .foregroundStyle(Palette.muted)
                    .fixedSize(horizontal: false, vertical: true)
                    .padding(.top, Metrics.Spacing.xs)
            } else {
                slotBar
                    .stands(as: "vault.logins.slot")
                if let statusLine {
                    VaultStatusLine(text: statusLine, isFlagged: true)
                }
                platesAndRows
            }
        }
        .privacySensitive()
        .opacity(scenePhase == .active ? 1 : 0)
        .accessibilityHidden(scenePhase != .active)
        .animation(nil, value: scenePhase)
        .background {
            // Command F focuses login search when open on Mac / hardware keyboard.
            if isOpen, lockedCount > 8 {
                Button("") { isSearchFocused = true }
                    .keyboardShortcut("f", modifiers: .command)
                    .hidden()
            }
        }
        .task { method = await LifeStore.ownerCheckMethod() }
        .task(id: scenePhase == .active ? settingsActions.vaultAdditions : nil) {
            if scenePhase == .active { await refreshAfterMutation() }
        }
        .task(id: visit.checking) {
            if let attempt = visit.checking { await unlock(attempt) }
        }
        .task(id: visit.checking) { await showBusyIfWaiting() }
        .onChange(of: scenePhase) { _, next in
            if next == .background { lockImmediately() }
        }
        .onChange(of: settingsActions.pairedLife) { _, _ in
            lockImmediately()
        }
        .onChange(of: query) { _, next in
            if !next.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty, !deletedIDs.isEmpty {
                pruneDeleted()
            }
        }
        .onDisappear {
            lockImmediately()
        }
    }

    // MARK: Action pair

    private var actionPair: some View {
        let layout =
            dynamicTypeSize.isAccessibilitySize
            ? AnyLayout(VStackLayout(spacing: Metrics.Spacing.s))
            : AnyLayout(HStackLayout(spacing: Metrics.Spacing.s))
        let addZoom = zoomID(scope, "addLogin")
        let bringZoom = zoomID(scope, "bringLogins")
        return layout {
            Button("Add a login") {
                door.open(.vault(.addLogin), zoom: .from(addZoom))
            }
            .buttonStyle(.pill(.quiet, size: .row))
            .disabled(isPasscodeMissing)
            .pageZoomSource(addZoom)
            .accessibilityIdentifier(AID.vaultAddLogin)

            Button("Bring logins") {
                door.open(.vault(.loginSources), zoom: .from(bringZoom))
            }
            .buttonStyle(.pill(isEmpty ? .filled : .quiet, size: .row))
            .disabled(isPasscodeMissing)
            .pageZoomSource(bringZoom)
            .accessibilityIdentifier("vault.bringLogins")
        }
    }

    // MARK: Slot bar (fixed 52 pt)

    private var slotBar: some View {
        ZStack(alignment: .leading) {
            if isOpen {
                HStack(spacing: Metrics.Spacing.s) {
                    if lockedCount > 8 || !query.isEmpty {
                        HStack(spacing: Metrics.Spacing.s) {
                            Glyph(.search, size: 16).foregroundStyle(Palette.muted)
                            TextField(
                                "Search \(lockedCount) logins",
                                text: $query,
                                prompt: Text("Search \(lockedCount) logins").foregroundStyle(Palette.muted)
                            )
                            .font(.body15)
                            .foregroundStyle(Palette.fg)
                            .tint(Palette.fg)
                            .textInputAutocapitalization(.never)
                            .autocorrectionDisabled()
                            .focused($isSearchFocused)
                            .accessibilityIdentifier(AID.vaultLoginsSearch)
                            if !query.isEmpty {
                                Button {
                                    query = ""
                                } label: {
                                    Glyph(.close, size: 14).foregroundStyle(Palette.muted)
                                        .frame(width: Metrics.tapTarget, height: Metrics.tapTarget)
                                        .contentShape(.circle)
                                }
                                .buttonStyle(.plain)
                                .accessibilityLabel("Clear search")
                            }
                        }
                        .padding(.horizontal, Metrics.Spacing.content)
                        .frame(minHeight: Metrics.tapTarget)
                        .background(Palette.tint, in: .capsule)
                        .frame(maxWidth: .infinity)
                    } else {
                        Text(VaultCopy.plural(lockedCount, "login"))
                            .font(.body15)
                            .foregroundStyle(Palette.muted)
                            .frame(maxWidth: .infinity, alignment: .leading)
                    }
                    Button("Lock") { lockByTap() }
                        .buttonStyle(.pill(.quiet, size: .compact, isCompactWidth: true))
                        .accessibilityIdentifier(AID.vaultLoginsLock)
                }
                .transition(.opacity.animation(reduceMotion ? .easeInOut(duration: 0.2) : Motion.standard.delay(0.20)))
            } else {
                Button("Show with \(VaultCopy.checkName(for: method))") {
                    visit.begin(pairing: settingsActions.pairedLife)
                }
                .buttonStyle(.pill(.filled, isBusy: showBusySpinner))
                .disabled(isUnread || isUnlocking)
                .accessibilityIdentifier(AID.vaultLoginsShow)
                .transition(.opacity.animation(Motion.leave))
            }
        }
        .frame(minHeight: Metrics.settingsRow)
        .padding(.bottom, Metrics.Spacing.s)
    }

    // MARK: Locked plates + open rows (same geometry, zero movement!)

    @ViewBuilder private var platesAndRows: some View {
        let plateCount = min(4, lockedCount)
        let rows = visibleLogins
        let trimmedQuery = query.trimmingCharacters(in: .whitespacesAndNewlines)

        if isOpen && !trimmedQuery.isEmpty {
            if rows.isEmpty {
                Text("No login matches “\(trimmedQuery)”.")
                    .font(.body15)
                    .foregroundStyle(Palette.muted)
                    .padding(.top, Metrics.Spacing.s)
            } else {
                LazyVStack(alignment: .leading, spacing: Metrics.Spacing.zero) {
                    ForEach(Array(rows.enumerated()), id: \.element.id) { index, item in
                        openLoginRow(item, index: index, animateIn: false)
                    }
                }
            }
        } else {
            // Top 0..<min(4, count) plates transform in place into rows 0..<4 with zero point shift.
            VStack(alignment: .leading, spacing: Metrics.Spacing.zero) {
                ForEach(0..<plateCount, id: \.self) { index in
                    let item = rows.indices.contains(index) ? rows[index] : nil
                    plateRow(index: index, item: item)
                        .stands(as: "vault.logins.row.\(index)")
                }
            }

            if !isOpen && lockedCount > 0 {
                Text("\(VaultCopy.plural(lockedCount, "login")), locked")
                    .font(.line)
                    .foregroundStyle(Palette.muted)
                    .frame(maxWidth: .infinity, alignment: .center)
                    .padding(.top, Metrics.Spacing.s)
                    .transition(.opacity)
            }

            if isOpen && rows.count > plateCount {
                LazyVStack(alignment: .leading, spacing: Metrics.Spacing.zero) {
                    ForEach(Array(rows.dropFirst(plateCount).enumerated()), id: \.element.id) { offset, item in
                        let index = plateCount + offset
                        openLoginRow(item, index: index, animateIn: true)
                    }
                }
                .transition(.opacity.animation(reduceMotion ? .easeInOut(duration: 0.2) : Motion.standard.delay(0.24)))
            }
        }
    }

    /// Locked plate that morphs directly into row `index` without shifting icon, baseline, or height.
    private func plateRow(index: Int, item: PreparedLogin?) -> some View {
        let isRevealed = isOpen && item != nil
        let isDeleted = item.map { deletedIDs.contains($0.id) } ?? false
        let deleteFailure = item.flatMap { deleteFailures[$0.id] }
        let wordDelay = reduceMotion ? 0 : Double(index) * 0.04 + 0.06
        let tintDelay = reduceMotion ? 0 : 0.12
        let widthFraction = Self.plateBarWidths[index % Self.plateBarWidths.count]

        return VaultHeldRow(holdsHeight: isDeleted) {
            let layout =
                dynamicTypeSize.isAccessibilitySize
                ? AnyLayout(VStackLayout(alignment: .leading, spacing: Metrics.Spacing.s))
                : AnyLayout(HStackLayout(spacing: Metrics.Spacing.m))
            layout {
                HStack(spacing: Metrics.Spacing.m) {
                    ZStack {
                        Glyph(.key, size: 18)
                            .foregroundStyle(Palette.fg)
                            .opacity(isRevealed ? 0 : 1)
                        if let item {
                            VaultLetterTile(site: item.login.origin.text)
                                .opacity(isRevealed ? 1 : 0)
                        }
                    }
                    .frame(width: Metrics.Settings.rowTile, height: Metrics.Settings.rowTile)
                    .animation(
                        reduceMotion ? .easeInOut(duration: 0.2) : Motion.standard.delay(isRevealed ? tintDelay : 0),
                        value: isRevealed
                    )

                    ZStack(alignment: .leading) {
                        // Locked capsule bar in the exact title slot.
                        GeometryReader { geo in
                            Capsule()
                                .fill(Palette.frame)
                                .frame(width: max(40, geo.size.width * widthFraction), height: barHeight)
                                .frame(maxHeight: .infinity, alignment: .center)
                                .opacity(isRevealed ? 0 : 1)
                                .blur(radius: (!reduceMotion && isRevealed) ? 4 : 0)
                        }
                        .frame(height: plateHeight)
                        .allowsHitTesting(false)
                        .accessibilityHidden(true)

                        if let item {
                            loginWords(item, isDeleted: isDeleted, deleteFailure: deleteFailure)
                                .opacity(isRevealed ? 1 : 0)
                                .blur(radius: (!reduceMotion && !isRevealed) ? 6 : 0)
                                .animation(
                                    reduceMotion
                                        ? .easeInOut(duration: 0.2)
                                        : Motion.standard.delay(isRevealed ? wordDelay : 0),
                                    value: isRevealed
                                )
                        }
                    }
                    .frame(maxWidth: .infinity, alignment: .leading)
                }

                if let item, isRevealed, !isDeleted {
                    Button("Delete") { confirmDelete(item.login) }
                        .buttonStyle(.pill(.quiet, size: .compact, isCompactWidth: true))
                        .accessibilityLabel("Delete \(item.login.origin.text), \(item.login.account)")
                        .transition(
                            .opacity.animation(reduceMotion ? .easeInOut(duration: 0.2) : Motion.standard.delay(0.24)))
                }
            }
            .padding(.vertical, Metrics.Spacing.s)
            .opacity(isDeleted ? Metrics.Opacity.dim : 1)
            .background {
                RoundedRectangle(cornerRadius: 14, style: .continuous)
                    .fill(Palette.tint)
                    .padding(.vertical, 3)
                    .opacity(isRevealed ? 0 : 1)
                    .animation(
                        reduceMotion ? .easeInOut(duration: 0.2) : Motion.standard.delay(isRevealed ? tintDelay : 0.1),
                        value: isRevealed
                    )
            }
        }
        .accessibilityFocused($focusedRowID, equals: item?.id)
    }

    private func openLoginRow(_ item: PreparedLogin, index: Int, animateIn: Bool) -> some View {
        let isDeleted = deletedIDs.contains(item.id)
        let deleteFailure = deleteFailures[item.id]
        return VaultHeldRow(holdsHeight: isDeleted) {
            let layout =
                dynamicTypeSize.isAccessibilitySize
                ? AnyLayout(VStackLayout(alignment: .leading, spacing: Metrics.Spacing.s))
                : AnyLayout(HStackLayout(spacing: Metrics.Spacing.m))
            layout {
                HStack(spacing: Metrics.Spacing.m) {
                    VaultLetterTile(site: item.login.origin.text)
                    loginWords(item, isDeleted: isDeleted, deleteFailure: deleteFailure)
                        .frame(maxWidth: .infinity, alignment: .leading)
                }
                if !isDeleted {
                    Button("Delete") { confirmDelete(item.login) }
                        .buttonStyle(.pill(.quiet, size: .compact, isCompactWidth: true))
                        .accessibilityLabel("Delete \(item.login.origin.text), \(item.login.account)")
                }
            }
            .padding(.vertical, Metrics.Spacing.s)
            .opacity(isDeleted ? Metrics.Opacity.dim : 1)
        }
        .stands(as: "vault.logins.row.\(index)")
        .accessibilityFocused($focusedRowID, equals: item.id)
    }

    private func loginWords(_ item: PreparedLogin, isDeleted: Bool, deleteFailure: String?) -> some View {
        VStack(alignment: .leading, spacing: Metrics.Spacing.optical) {
            Text(verbatim: item.login.origin.text)
                .font(.rowTitle)
                .foregroundStyle(Palette.fg)
                .fixedSize(horizontal: false, vertical: true)
            if isDeleted {
                Text("Deleted")
                    .font(.line)
                    .foregroundStyle(Palette.muted)
                    .appears(Motion.replaces)
            } else if let deleteFailure {
                Text(deleteFailure)
                    .font(.line)
                    .foregroundStyle(Palette.flag)
                    .fixedSize(horizontal: false, vertical: true)
            } else {
                Text(verbatim: item.login.account)
                    .font(.line)
                    .foregroundStyle(Palette.muted)
                    .fixedSize(horizontal: false, vertical: true)
                    .accessibilityLabel(item.login.account)
            }
        }
        .multilineTextAlignment(.leading)
    }

    // MARK: Error / no-passcode views

    @ViewBuilder private var noPasscodeView: some View {
        Text(DestinationCopy.setPasscode)
            .font(.body15)
            .foregroundStyle(Palette.flag)
            .fixedSize(horizontal: false, vertical: true)
        if PhoneServices.keepsPaymentCards {
            Text("Logins saved before are erased when the passcode is turned off.")
                .font(.body15)
                .foregroundStyle(Palette.muted)
                .fixedSize(horizontal: false, vertical: true)
                .padding(.top, Metrics.Spacing.s)
        }
    }

    @ViewBuilder private var readFailedView: some View {
        Text("Couldn’t read saved logins.")
            .font(.body15)
            .foregroundStyle(Palette.flag)
            .fixedSize(horizontal: false, vertical: true)
        Button("Try again") {
            Task { await summary.refreshLocal() }
        }
        .buttonStyle(.pill(.quiet, size: .row))
        .padding(.top, Metrics.Spacing.m)
    }

    // MARK: Actions

    private func showBusyIfWaiting() async {
        guard let attempt = visit.checking else { return }
        do { try await Task.sleep(for: .milliseconds(300)) } catch { return }
        if visit.checking == attempt { showBusySpinner = true }
    }

    /// The system check and Keychain reads may finish even after SwiftUI cancels this visit.
    private func unlock(_ attempt: UUID) async {
        func isCurrent() -> Bool {
            !Task.isCancelled && visit.accepts(attempt, pairing: settingsActions.pairedLife)
        }
        defer {
            if visit.checking == attempt {
                visit.lock()
                showBusySpinner = false
            }
        }
        guard isCurrent(), let savedLogins = settingsActions.savedLogins else { return }
        statusLine = nil
        let refusal = await LifeStore.verifyDeviceOwner(reason: "See your saved logins")
        guard isCurrent() else { return }
        if let refusal {
            if refusal != .cancelled { statusLine = "Couldn’t confirm it’s you. Try again." }
            return
        }
        let list = await savedLogins.readAvailableMetadata(requireComplete: true)
        guard isCurrent() else { return }
        guard let list else {
            statusLine = "Couldn’t read saved logins."
            return
        }
        let ready = await Self.prepare(list)
        guard isCurrent() else { return }
        prepared = ready
        guard !ready.isEmpty else { return }
        showBusySpinner = false
        Haptics.play(.success)
        deletedIDs = []
        deleteFailures = [:]
        withAnimation(reduceMotion ? .easeInOut(duration: 0.2) : Motion.standard) {
            visit.open(attempt, pairing: settingsActions.pairedLife)
        }
        AccessibilityNotification.Announcement("\(VaultCopy.plural(ready.count, "login")) shown").post()
        focusedRowID = ready.first?.id
    }

    private func lockByTap() {
        withAnimation(reduceMotion ? nil : Motion.leave) {
            clearLogins()
        }
    }

    private func lockImmediately() {
        var transaction = Transaction()
        transaction.disablesAnimations = true
        withTransaction(transaction) { clearLogins() }
    }

    private func clearLogins() {
        visit.lock()
        showBusySpinner = false
        prepared = nil
        query = ""
        isSearchFocused = false
        focusedRowID = nil
        deletedIDs = []
        deleteFailures = [:]
        statusLine = nil
    }

    private func pruneDeleted() {
        guard !deletedIDs.isEmpty, let current = prepared else { return }
        prepared = current.filter { !deletedIDs.contains($0.id) }
        deletedIDs = []
    }

    private func refreshAfterMutation() async {
        let pairing = settingsActions.pairedLife
        let opened = visit.opened
        await summary.refreshLocal()
        guard !Task.isCancelled, let opened, opened == visit.opened, settingsActions.pairedLife == pairing,
            let savedLogins = settingsActions.savedLogins
        else { return }
        let list = await savedLogins.readAvailableMetadata(requireComplete: true)
        let ready: [PreparedLogin]?
        if let list { ready = await Self.prepare(list) } else { ready = nil }
        guard !Task.isCancelled, opened == visit.opened, settingsActions.pairedLife == pairing else { return }
        if let ready {
            prepared = ready
            statusLine = nil
        } else {
            statusLine = "Couldn’t refresh saved logins."
        }
    }

    private func confirmDelete(_ login: SavedLogin) {
        Haptics.play(.warning)
        let syncNote =
            summary.compared != nil ? ". A copy on your computer stays. Delete that in Sync." : ""
        door.open(
            .confirm(
                .init(
                    title: "Delete this login?",
                    message: "\(login.account) on \(login.origin.text)\(syncNote)",
                    action: "Delete",
                    isDestructive: true
                ) {
                    guard let savedLogins = settingsActions.savedLogins else { return }
                    if savedLogins.delete(login) {
                        deleteFailures[login.id] = nil
                        withAnimation(reduceMotion ? nil : Motion.standard) {
                            _ = deletedIDs.insert(login.id)
                        }
                        if let current = prepared,
                            let idx = current.firstIndex(where: { $0.id == login.id }),
                            let next = current.dropFirst(idx + 1).first(where: { !deletedIDs.contains($0.id) })
                        {
                            focusedRowID = next.id
                        }
                        Task { await summary.refreshLocal() }
                    } else {
                        deleteFailures[login.id] = "Couldn’t delete this login."
                    }
                }
            ),
            zoom: .system
        )
    }

    @concurrent nonisolated private static func prepare(_ logins: [SavedLogin]) async -> [PreparedLogin] {
        logins
            .sorted {
                let siteOrder = $0.origin.text.localizedCaseInsensitiveCompare($1.origin.text)
                if siteOrder != .orderedSame { return siteOrder == .orderedAscending }
                return $0.account.localizedCaseInsensitiveCompare($1.account) == .orderedAscending
            }
            .map { login in
                let folded = "\(login.origin.text) \(login.account)"
                    .folding(options: [.caseInsensitive, .diacriticInsensitive], locale: .current)
                return PreparedLogin(login: login, folded: folded)
            }
    }
}
