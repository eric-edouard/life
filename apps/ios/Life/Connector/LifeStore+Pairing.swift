import LifeSettingsMeta
import Glance
import LifeCache
import LifeActions
import LifeMessaging
import LifeNavigation
import LifeReadState
import LifeThreadState
import LifeTransport
import LifeWire
import Foundation
import LifeUI
import MacLink
import Observation
import os
import ServerAPI
import SwiftUI
import UserNotifications

extension LifeStore {
    // MARK: Pairing

    /// The active pairing's read target (`origin` + optional `clientID`), with no generation.
    var pairedTarget: PairingTarget? { reachability.pairedLife?.target }

    /// Whether a `.notPaired` reply for `target` applies to the active pairing.
    func isCurrentPairing(_ target: PairingTarget) -> Bool {
        target.admits(origin: pairedOrigin, clientID: pairedClientID)
    }

    /// The owner forgot this computer: clear the pairing and everything kept for it.
    func forgetPairing() {
        tokens.clear()
        macPassword.sweep(keeping: nil)
        messaging.codes.pair(nil, messaging: messaging, api: api, forget: true)
        guard pairedOrigin != nil else { return }
        reachability.setPairing(origin: nil, clientID: nil)
        unlock.paired(nil)
        startOver()
        cards.setPairingScope(origin: nil, clientID: nil)
        hostMove.syncPairing(origin: nil, clientID: nil)
    }

    /// The app can start for a background event before its protected files are readable.
    func restoreProtectedCachesIfNeeded() {
        if pairedOrigin == nil, let endpoint = tokens.reload()?.endpoint {
            reachability.setPairing(origin: endpoint.origin, clientID: endpoint.clientID)
            messaging.codes.pair(pairedLife, messaging: messaging, api: api)
            cards.setPairingScope(origin: endpoint.origin, clientID: endpoint.clientID)
            hostMove.syncPairing(origin: endpoint.origin, clientID: endpoint.clientID)
            unlock.paired(endpoint.computer)
            messaging.list.restoreCacheIfNeeded(Self.chatListCache(tokens))
            if personCache == nil { personCache = Self.personPageCache(tokens) }
            warmFaces()
        }
        thread.restoreIfNeeded()
        cards.restoreQueuedIfNeeded()
        cards.restoreDismissedAppearancesIfNeeded()
    }

    private static func encryptedCache(_ tokens: any TokenStore, folder: String) -> ReadCache? {
        tokens.load().flatMap { credentials in
            MacLinkSecret.read().map {
                ReadCache(
                    directory: URL.applicationSupportDirectory.appending(path: folder),
                    secret: $0, pairing: credentials.endpoint)
            }
        }
    }

    static func chatListCache(_ tokens: any TokenStore) -> ReadCache? {
        encryptedCache(tokens, folder: "lifelog/chat-list")
    }

    static func personPageCache(_ tokens: any TokenStore) -> ReadCache? {
        encryptedCache(tokens, folder: "lifelog/people")
    }

    /// Another Life, or none: nothing of the last one stays (its reads and their copies, files, cards, answers and their
    /// keys), and every read or action of it still under way applies nothing (`PairingGeneration`).
    private func startOver() {
        if PhoneServices.needsPhoneSetup {
            do { try ActivityKeys.device(directory: AppGroup.container).forget() } catch {
                appEvent("life_activity.binding_clear_failed", [:])
            }
        }
        showsHiddenInLife = false
        hiddenContent.reset()
        hiddenResetEpoch &+= 1
        ClipAudio.clear()
        SettingsRepairs.startOver(in: .standard)
        SettingsReminders.startOver(in: .standard)
        hostUpdates.reset()
        homeGlance.clear()
        watch?.clear(now: now())
        cache.clear()
        forgetSearch()
        ThreadNotificationCache.clearExchanges(in: AppGroup.defaults)
        ThreadNotificationCache.clearPendingWake(in: AppGroup.defaults)
        thread.startOver()
        liveVoiceSession.end()
        if let target = pairedTarget {
            restoreRememberedLiveVoice(for: target)
        } else {
            clearRememberedLiveVoice()
        }
        cards.startOver()
        uploads.startOver()
        dropFiles(except: [])
        designReadStore.startOver()
        personStore.startOver()
        personReachStore.startOver()
        personCache?.clear()
        personCache = Self.personPageCache(tokens)
        mattersStore.startOver()
        projectsStore.startOver()
        linksStore.startOver()
        peopleStore.startOver()
        integrationsStore.startOver()
        usagePeriod.reset()
        errorPeriod.reset()
        PhoneReport.UsageTracker.reset()
        PhoneReport.FailureTracker.reset()
        HeldReports().clear()
        settingsStore.startOver()
        computerLoadStore.startOver()
        screenTodayStore.startOver()
        connectedLivesStore.startOver()
        instructionsStore.startOver()
        agentsStore.startOver()
        agentWorkStore.startOver()
        reachability.resetConnection()
        parties.startOver()
        messaging.startOver(cache: Self.chatListCache(tokens))
        messaging.codes.pair(pairedLife, messaging: messaging, api: api)
        composers.startOver()
        runs.startOver(pairing: parties.generation.current)
    }

    /// Registers this app with Life, has the pairing code approve it, then reads everything as the first proof. The
    /// tokens are kept only once Life approved: a failed pairing leaves the old one working, and throws why.
    func pair(_ link: LifePairing, onStep: (PairStep) -> Void = { _ in }) async throws {
        onStep(.accepting)
        let credentials = try await approve(link)
        guard try tokens.savePairing(credentials, scanned: link) else { throw Pairing.NotKept() }
        reachability.setPairing(origin: credentials.endpoint.origin, clientID: credentials.endpoint.clientID)
        unlock.paired(credentials.endpoint.computer)
        // Another Life may be this one: nothing of the last one stays.
        startOver()
        cards.setPairingScope(origin: credentials.endpoint.origin, clientID: credentials.endpoint.clientID)
        hostMove.syncPairing(origin: credentials.endpoint.origin, clientID: credentials.endpoint.clientID)
        onStep(.reading)
        await refreshForPairing()
        // The last pairing's reminders left this phone: these are set now, not at the next contact.
        thread.remindersMoved?()
        await bounded(seconds: Self.pairCatalogTimeout) { await self.refreshDesignCatalog() }
        guard PhoneServices.needsPhoneSetup else { return }
        Task { await proveWebAddress() }
        Task { await sendLiveActivityTokens() }
    }

    private static let pairReadTimeout: Double = 15
    private static let pairCatalogTimeout: Double = 5

    /// Bounded post-pair read so a slow or stalled thread never traps pairing step 3 indefinitely (#3475).
    func refreshForPairing() async {
        await bounded(seconds: Self.pairReadTimeout) { await self.refresh() }
    }

    private func bounded(seconds: Double, _ work: @escaping @Sendable @MainActor () async -> Void) async {
        await withCheckedContinuation { (continuation: CheckedContinuation<Void, Never>) in
            var resumed = false
            @MainActor func finish() {
                guard !resumed else { return }
                resumed = true
                continuation.resume()
            }
            let timer = Task { @MainActor in
                try? await Task.sleep(for: .seconds(seconds))
                finish()
            }
            Task { @MainActor in
                await work()
                timer.cancel()
                finish()
            }
        }
    }

    internal func reconnectMessagingNetwork(_ request: NetworkReconnectRequest) async throws -> NetworkReconnectReply {
        try await api.reconnectMessagingNetwork(request)
    }

    internal func removeMessagingNetwork(_ network: String) async throws -> NetworkRemoveReply {
        let reply = try await api.removeMessagingNetwork(NetworkRemoveRequest(network: network, confirmed: true))
        await refreshNetworks()
        return reply
    }

    internal func estimateHistory(from: String) async throws -> HistoryEstimate {
        try await api.estimateHistory(from: from)
    }

    func signInCard(for source: String) -> RequestForOwner? {
        let ask = cards.ask("fix:signed-out/\(source)")
        return ask?.isAnswerable == true ? ask?.requestForOwner : nil
    }

    /// Register the newest token under the paired phone's key. On generation conflict renew all tokens together once.
    internal func setLiveActivityToken(_ hex: String, askId: UUID?, retry: Bool = true) async {
        guard let target = pairedTarget, liveActivityTokens() != nil else { return }
        let taskID = Awake()
        taskID.id = UIApplication.shared.beginBackgroundTask(withName: "live-activity-token") { taskID.end() }
        defer { taskID.end() }
        do {
            try await api.setLiveActivityToken(hex, askId: askId)
            appEvent("life_activity.token_sent", ["kind": askId == nil ? "start" : "activity"])
        } catch is ActivityKeyRenewed where retry && isCurrentPairing(target) {
            await sendLiveActivityTokens(retry: false)
        } catch {
            appEvent("life_activity.token_failed", [:])
        }
    }

    internal func clearLiveActivityTokens() async {
        guard pairedOrigin != nil, liveActivityTokens() == nil else { return }
        let taskID = Awake()
        taskID.id = UIApplication.shared.beginBackgroundTask(withName: "live-activity-clear") { taskID.end() }
        defer { taskID.end() }
        do { try await api.clearLiveActivityTokens() } catch { appEvent("life_activity.tokens_clear_failed", [:]) }
    }

    /// On launch or reconnect even unchanged tokens must reach a newly upgraded or restored host.
    func sendLiveActivityTokens(retry: Bool = true) async {
        guard let target = pairedTarget else { return }
        guard let current = liveActivityTokens() else {
            await clearLiveActivityTokens()
            return
        }
        // The confirmation may have reached the host just before the previous app process ended.
        do { try await api.confirmActivity(nil) } catch { return }
        for (askId, hex) in current {
            guard isCurrentPairing(target) else { return }
            if liveActivityTokens()?.contains(where: { $0.askId == askId && $0.hex == hex }) == true {
                await setLiveActivityToken(hex, askId: askId, retry: retry)
            }
        }
    }

    internal func refreshAfterNetworkReconnect() async {
        async let refreshedCards: Void = refreshItems()
        async let refreshedIntegrations: Void = refreshIntegrations()
        async let refreshedSettings: Void = refreshSettings()
        async let refreshedChats: Void = messaging.list.refresh()
        _ = await (refreshedIntegrations, refreshedSettings, refreshedChats, refreshedCards)
    }
}
