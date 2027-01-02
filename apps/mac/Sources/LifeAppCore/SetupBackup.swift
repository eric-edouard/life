import Foundation
import LifeAppWire

extension Setup {
    /// Whether "Back up here" has a folder he picked to go to.
    public var canStartBackup: Bool { folder != nil && !startingBackup && !checkingFolders }

    // MARK: - Step 8: the copy

    /// How long one read of the unsaved key may take, as on Windows: a hung one is ended, and the next refresh asks again.
    static let keyReadLimit: Duration = .seconds(15)

    /// The cloud folders this Mac already has (`life backup folders`). He picks one: none is picked for him.
    public func readFolders(report: Bool = true) async {
        guard !checkingFolders, !startingBackup else { return }
        checkingFolders = true
        defer { checkingFolders = false }
        let end = report ? host.progress.start(.folders, at: .backup) : nil
        let found = await readAnswer(["backup", "folders"], as: [CloudFolder].self, operation: .backupFolders)
        end?(found == nil ? .failed : .ok)
        checkedFolders = true
        folders = found ?? []
        folder = folders.first { $0.path == folder?.path }
        backupWhy =
            found == nil ? "Life couldn’t check your cloud folders. Allow access if macOS asks, then try again." : nil
        // Confirmed absence of cloud folders skips Backup automatically in first-run; Settings keeps the empty state.
        if let found, found.isEmpty, step == .backup, explicit == nil, !isRecoveringKey,
            backupKey == nil, !isKeyUnread, backupRepository == nil, !startingBackup, !isBackupInFlight
        {
            if backingIntoBackup { back() } else { advance() }
        }
    }

    /// Drive may appear after the page opens. Stop when a destination appears or the page goes away.
    public func discoverFolders() async {
        await readFolders()
        while folders.isEmpty && step == .backup && !Task.isCancelled {
            do { try await Task.sleep(for: .seconds(5)) } catch { return }
            await readFolders(report: false)
        }
    }

    /// A recovery key waits for him, and the page doesn't have it: nothing is done yet, and nothing may be started.
    public var isKeyUnread: Bool {
        supervisor.info?.backupKeyUnsaved == true && backupKey == nil && !saidKeySaved && !isBackupInFlight
    }

    /// The key of a backup he hasn't said he saved, asked of the helper again: Life quit, the window closed, or he
    /// stopped waiting for it.
    func readUnsavedKey() async {
        guard supervisor.info?.backupKeyUnsaved == true, !saidKeySaved, !isBackupInFlight, !readingUnsavedKey
        else { return }
        if backupKey == nil {
            readingUnsavedKey = true
            defer { readingUnsavedKey = false }
            let kept = await host.within(Self.keyReadLimit) { [host] in await host.run(["backup", "unsaved-key"]) }
            guard !Task.isCancelled, backupKey == nil, !saidKeySaved else { return }
            let key = kept.flatMap { $0.code == 0 ? $0.out.trimmed : nil } ?? ""
            isKeyReadFailed = key.isEmpty
            guard !key.isEmpty else { return }
            backupWhy = nil
            keyPendingState = .observedPending
            backupKey = key
            // Read back, not made here: an earlier run left it, so it is a recovery even on the Backup page.
            openKeyRecovery()
            return
        }
        // Also a key read while another step showed: it is never left behind the end of setup.
        if closingState != nil || step == .voice || step != .backup { openKeyRecovery() }
    }

    /// A key made in this setup for the phone it pairs next, while none has paired.
    var isKeyWaitingForPhone: Bool {
        madeKeyForPhone || supervisor.info?.backupKeyWaitsForPhone == true
    }

    /// "Pair later" with a backup on: no phone keeps its key now, so he sees it, and setup ends once he saved it.
    /// Asking the helper for it is what makes Life show it from now on, after a restart too.
    func showWaitingKey() async {
        guard !readingUnsavedKey, backupKey == nil else { return }
        readingUnsavedKey = true
        defer { readingUnsavedKey = false }
        let kept = await host.within(Self.keyReadLimit) { [host] in await host.run(["backup", "unsaved-key"]) }
        // Paired meanwhile: that phone keeps it, and setup goes on.
        guard !pairing.isPaired, supervisor.info?.phonePaired != true else { return }
        let key = kept.flatMap { $0.code == 0 ? $0.out.trimmed : nil } ?? ""
        guard !key.isEmpty else {
            pairing.checkNote = "Life couldn’t show your recovery key. Try again."
            return
        }
        madeKeyForPhone = false
        endsAfterKey = true
        saidKeySaved = false
        backupWhy = nil
        keyPendingState = .awaitingFreshRead
        backupKey = key
        openKeyRecovery()
        onBackupKey?()
    }

    /// Releases the displayed key and update hold only after an observed `pending -> cleared` transition on an
    /// authoritative host read, never from a cached false, missing or failed status.
    func reconcilePendingKey() {
        guard backupKey != nil, !isBackupInFlight, !saidKeySaved else { return }
        guard supervisor.helperFailure == nil, let info = supervisor.info else { return }
        if info.backupKeyUnsaved == true {
            keyPendingState = .observedPending
        } else if info.backupKeyUnsaved == false, keyPendingState == .observedPending {
            keyPendingState = .idle
            backupKey = nil
            isRecoveringKey = false
            holdUpdates()
            finishKeyRecovery()
        }
    }

    /// Temporarily interrupts routing to show an unsaved recovery key without marking it an explicit visit or
    /// overwriting `keptStep`.
    func openKeyRecovery() {
        if step == .voice, closingState == nil { afterKey = .voice }
        closingState = nil
        isRecoveringKey = true
    }

    /// "Back up here": the helper mints the key and prints it; that key is the page's whole body until he saved it.
    /// Never discards a late successful key after cancel or window close, and never spawns overlapping `backup start` runs.
    public func startBackup() async {
        guard !startingBackup, !checkingFolders else { return }
        if let inFlight = backupInFlightTask {
            backupCancelled = false
            backupWhy = nil
            startingBackup = true
            await inFlight.value
            return
        }
        guard let folder else { return }
        startingBackup = true
        backupCancelled = false
        backupWhy = nil
        let targetPath = folder.path
        // First run pairs a phone next, which keeps the key by itself.
        let isPhoneNext = explicit == nil && supervisor.info?.phonePaired != true && isFirstRunUnfinished
        let task = Task { @MainActor [weak self] in
            guard let self else { return }
            let made = await self.host.run(
                ["backup", "start", targetPath] + (isPhoneNext ? ["--until-paired"] : []))
            self.backupInFlightTask = nil
            self.startingBackup = false
            if made.code == 0 {
                self.backupCancelled = false
                self.backupWhy = nil
                let key = made.out.trimmed
                guard !key.isEmpty else {
                    await self.goOnWithoutKey(isPhoneNext: isPhoneNext)
                    return
                }
                self.saidKeySaved = false
                self.keyPendingState = .awaitingFreshRead
                self.backupKey = key
                if self.step != .backup || self.closingState != nil { self.openKeyRecovery() }
                self.onBackupKey?()
                await self.readSettings(refreshVoice: false)
                await self.refreshVoiceConfiguration()
                return
            }
            if self.backupCancelled {
                self.backupCancelled = false
                self.backupWhy = "Backup setup didn’t finish. You can try again."
            } else {
                self.backupWhy = "Life couldn’t make a backup here. Check folder access or choose another drive."
            }
        }
        backupInFlightTask = task
        await task.value
    }

    /// A backup was made and a phone keeps its key: on to the next step, or its key now if he already left pairing for later.
    private func goOnWithoutKey(isPhoneNext: Bool) async {
        madeKeyForPhone = isPhoneNext
        await readSettings(refreshVoice: false)
        await refreshVoiceConfiguration()
        if isPhoneNext, closingState == .pairLater {
            await showWaitingKey()
        } else if step == .backup, closingState == nil {
            advance()
        }
    }

    /// Unblocks the Backup footer if a cloud mount stalls while still preserving any late recovery key on success.
    public func cancelBackup() {
        guard startingBackup else { return }
        backupCancelled = true
        startingBackup = false
        backupWhy =
            "Stopped waiting. Backup setup continues in the background, and Life will show your recovery key if it finishes."
    }

    /// "I saved it": Life never shows the key again, and routing continues without marking recovery explicit.
    /// The key stays on the page until that is written.
    public func savedKey() async {
        guard backupKey != nil, !saidKeySaved else { return }
        saidKeySaved = true
        guard await host.run(["backup", "key-saved"]).code == 0 else {
            saidKeySaved = false
            backupWhy = "Life couldn’t save that. Try again."
            return
        }
        backupWhy = nil
        keyPendingState = .idle
        isRecoveringKey = false
        backupKey = nil
        holdUpdates()
        finishKeyRecovery()
        // Setup's end stops its reads: Life must not go on believing a key waits, and open setup for it again.
        Task { await supervisor.refresh() }
    }

    /// After confirming a recovery key, continue unfinished first run at its saved destination (Backup advances to Pair),
    /// otherwise return to the interrupted visit or close. Never marks recovery explicit.
    private func finishKeyRecovery() {
        if endsAfterKey {
            endsAfterKey = false
            end()
            return
        }
        if let opened = afterKey {
            afterKey = nil
            jump(to: opened)
            return
        }
        if let activeExplicit = explicit {
            if activeExplicit == .backup {
                end()
            }
            return
        }
        if isFirstRunUnfinished {
            let saved = Self.savedStep(in: host.defaults)
            if let saved, saved != .backup, Self.postInitFirstRunSteps.contains(saved) {
                keep(saved)
            } else {
                keep(.pair)
            }
            return
        }
        end()
    }

    /// An update never ends the app between a key's making and his saving it.
    func holdUpdates() { supervisor.isRecoveryKeyWaiting = backupKey != nil || isBackupInFlight || isKeyUnread }

    /// Whether a `backup start` helper run is currently executing in the background.
    public var isBackupInFlight: Bool { backupInFlightTask != nil }

    /// A folder tapped: where the copy would go.
    public func select(folder picked: CloudFolder) {
        guard !isBackupInFlight else { return }
        folder = picked
    }

    /// The cloud a copy would go to, by the folder's first name: what may never read his key.
    public var provider: String {
        folder?.name.components(separatedBy: " ").first ?? "your cloud"
    }

}
