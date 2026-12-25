import Foundation
import LifeSettingsCore
import LifeWire
import Observation

/// Observable state and serialized write coordinator for shared settings screens.
@preconcurrency @MainActor @Observable
public final class SettingsStore {
    public struct PendingConfirmation: Identifiable, Sendable {
        public let id: UUID
        public let key: String
        public let confirmation: SettingConfirmation
        let execute: @MainActor @Sendable () -> Void

        init(
            key: String,
            confirmation: SettingConfirmation,
            execute: @escaping @MainActor @Sendable () -> Void
        ) {
            self.id = UUID()
            self.key = key
            self.confirmation = confirmation
            self.execute = execute
        }
    }

    public private(set) var view: SettingsView?
    public private(set) var isLoading = false
    public private(set) var loadError: String?
    public private(set) var failures: [String: String] = [:]
    public private(set) var busyKeys: Set<String> = []
    public var pendingConfirmation: PendingConfirmation?

    private let transport: any SettingsTransport
    private let saves = SettingSaves()
    private var busyCounts: [String: Int] = [:]
    private var activeLoad: Task<Void, Never>?

    public init(transport: any SettingsTransport) {
        self.transport = transport
    }

    /// Initial load (sets `isLoading` while no snapshot is loaded yet) and deduplicates concurrent callers.
    public func load() async {
        if let activeLoad {
            await activeLoad.value
            return
        }
        let task = Task { [weak self] in
            guard let self else { return }
            let showSpinner = self.view == nil
            if showSpinner { self.isLoading = true }
            defer {
                if showSpinner { self.isLoading = false }
                self.activeLoad = nil
            }
            await self.refresh()
        }
        activeLoad = task
        await task.value
    }

    /// Refreshes `view` from the transport without clearing the current snapshot on failure.
    public func refresh() async {
        switch await transport.readSettings() {
        case .success(let loaded):
            view = loaded
            loadError = nil
        case .failure(let error):
            loadError = error.reason
        }
    }

    /// Requests a whole-value change (or `.null` reset), prompting for confirmation first when required.
    public func requestChange(_ setting: Setting, to value: SettingValue) {
        if let confirmation = SettingConfirmation.make(for: setting, to: value) {
            pendingConfirmation = PendingConfirmation(key: setting.key, confirmation: confirmation) { [weak self] in
                guard let self else { return }
                Task { _ = await self.commitWholeChange(setting, to: value, confirmed: true) }
            }
            return
        }
        Task { _ = await commitWholeChange(setting, to: value, confirmed: false) }
    }

    /// Commits a whole-value change through `SettingSaves.pick`, refreshing on success or storing any refusal.
    @discardableResult
    public func commitWholeChange(
        _ setting: Setting,
        to value: SettingValue,
        confirmed: Bool
    ) async -> SettingSave {
        failures.removeValue(forKey: setting.key)
        markBusy(setting.key)
        defer { unmarkBusy(setting.key) }

        let transport = self.transport
        let change = SettingChangeRequest.Change(key: setting.key, value: value)
        let result = await saves.pick(setting.key) {
            await transport.changeSettings([change], confirmed: confirmed)
        }
        switch result {
        case .saved:
            await refresh()
        case .refused(let why):
            failures[setting.key] = why
        case .passed:
            break
        }
        return result
    }

    /// Requests a partial change (`.list` or `.multi`), checking confirmation on the candidate value and committing
    /// against a fresh `readSettings()` read so rapid toggles never clobber each other.
    @preconcurrency
    public func requestPartialChange(
        _ setting: Setting,
        by transform: @escaping @Sendable (SettingValue) -> SettingValue,
        onSaved: (@MainActor @Sendable () -> Void)? = nil
    ) {
        let candidate = transform(setting.value)
        if let confirmation = SettingConfirmation.make(for: setting, to: candidate) {
            pendingConfirmation = PendingConfirmation(key: setting.key, confirmation: confirmation) { [weak self] in
                guard let self else { return }
                Task {
                    let result = await self.commitPartialChange(setting, confirmed: true, by: transform)
                    if result == .saved { onSaved?() }
                }
            }
            return
        }
        Task {
            let result = await commitPartialChange(setting, confirmed: false, by: transform)
            if result == .saved { onSaved?() }
        }
    }

    /// Commits a partial change through `SettingSaves.change` with a fresh `transport.readSettings()` read.
    @discardableResult
    @preconcurrency
    public func commitPartialChange(
        _ setting: Setting,
        confirmed: Bool,
        by transform: @escaping @Sendable (SettingValue) -> SettingValue
    ) async -> SettingSave {
        failures.removeValue(forKey: setting.key)
        markBusy(setting.key)
        defer { unmarkBusy(setting.key) }

        let transport = self.transport
        let key = setting.key
        let result = await saves.change(
            key,
            read: {
                switch await transport.readSettings() {
                case .success(let fresh):
                    return fresh.setting(key)?.value
                case .failure:
                    return nil
                }
            },
            by: transform,
            send: { next in
                await transport.changeSettings(
                    [SettingChangeRequest.Change(key: key, value: next)], confirmed: confirmed)
            }
        )
        switch result {
        case .saved:
            await refresh()
        case .refused(let why):
            failures[key] = why
        case .passed:
            break
        }
        return result
    }

    /// Confirms and executes the active pending confirmation.
    public func confirmPending() {
        let pending = pendingConfirmation
        pendingConfirmation = nil
        pending?.execute()
    }

    /// Dismisses the active pending confirmation without writing.
    public func cancelPending() {
        pendingConfirmation = nil
    }

    /// Clears any inline failure message for `key`.
    public func clearFailure(for key: String) {
        failures.removeValue(forKey: key)
    }

    private func markBusy(_ key: String) {
        busyCounts[key, default: 0] += 1
        busyKeys.insert(key)
    }

    private func unmarkBusy(_ key: String) {
        let remaining = (busyCounts[key] ?? 1) - 1
        if remaining <= 0 {
            busyCounts.removeValue(forKey: key)
            busyKeys.remove(key)
        } else {
            busyCounts[key] = remaining
        }
    }
}
