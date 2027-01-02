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
    /// Records an on-device "Hey Life" wake in both memory and AppGroup so tapping "Life is listening…" (even on cold launch)
    /// opens straight to its live state. With no network path a while already
    /// (`HeyLifeEnd.holds`), it says at once that Life will hear it once back.
    func noteSpokenWake(start: Date, end: Date) {
        thread.noteSpokenWake(start: start, end: end, screen: readScreenInFront())
        tellAskOutOfReach(triedAt: reachability.lastAsked)
        // Kept even out of reach: a delay, so a cold tap restores it and its entry still moves it on.
        if let endpoint = tokens.load()?.endpoint {
            ThreadNotificationCache.keepPendingWake(
                PendingSpokenWakeRecord(
                    at: start, origin: endpoint.origin.absoluteString, clientID: endpoint.clientID),
                in: AppGroup.defaults)
        }
    }

    /// The recent wake still waiting for its entry, of this pairing only: forgotten once sent, cancelled, answered or ended.
    func pendingSpokenWake() -> Date? {
        guard let endpoint = tokens.load()?.endpoint else { return nil }
        return ThreadNotificationCache.readPendingWake(
            origin: endpoint.origin, clientID: endpoint.clientID, from: AppGroup.defaults, now: now())?.at
    }

    /// Shows a wake an earlier run of the app heard, without its sound: he heard it then. Its first words went with that
    /// run and live words come back only from a "Hey Life" on, so he can send nothing cut short: the recording answers.
    func takeUpSpokenWake(_ wake: Date) {
        HeyLifeCue.markPlayed(askID: SpokenAskState.id(wakeStart: wake), kind: .wake)
        thread.noteSpokenWake(start: wake, end: wake)
    }

    /// Synchronously adopts any `NotificationService`-cached exchange for `pushId` (0 ms handoff before network refresh),
    /// or restores a recent pending spoken wake on a local "Life is listening…" tap.
    func prepareThreadForNotificationTap(pushId: String?, entryId: Int?, calendar: Calendar) {
        guard let endpoint = tokens.load()?.endpoint else { return }
        if let pushId,
            let cached = ThreadNotificationCache.read(
                pushId: pushId, origin: endpoint.origin, clientID: endpoint.clientID,
                from: AppGroup.defaults, now: now())
        {
            thread.adoptCachedExchange(
                entries: cached.entries, matchedEntryId: cached.matchedEntryId ?? entryId, calendar: calendar)
            return
        }
        if pushId == nil, entryId == nil, let wake = pendingSpokenWake() {
            takeUpSpokenWake(wake)
            thread.scroll.go(.bottom)
        }
    }

    /// Merges every exchange the notification extension kept for this pairing (`ThreadNotificationCache.recent`) into the
    /// thread, at once and without a read: the pushIds it held.
    @discardableResult
    func adoptNotifiedExchanges() -> Set<String> {
        guard let endpoint = tokens.load()?.endpoint else { return [] }
        let kept = ThreadNotificationCache.recent(
            origin: endpoint.origin, clientID: endpoint.clientID, from: AppGroup.defaults, now: now())
        for exchange in kept { thread.mergeNotifiedEntries(exchange.entries) }
        return Set(kept.map(\.pushId))
    }

    /// A thread push while the app is in front: returns once the open thread shows it (`PushedExchange.show`).
    func showPushedExchange(pushId: String?) async {
        await PushedExchange.show(pushId: pushId, adoptKept: { adoptNotifiedExchanges() }) { [weak self] in
            await self?.refreshItems()
        }
    }

    /// This phone rang reminder `id` itself with the thread open: whether its row came within the wait a push gets.
    func showOwnRing(of id: String, rungAt: Date) async -> Bool {
        // Half a minute of difference between the two clocks.
        let since = rungAt.addingTimeInterval(-30)
        await PushedExchange.show(pushId: nil, adoptKept: { [] }) { [weak self] in
            // Life rings it a moment after this phone may: looked for until the wait ends.
            for _ in 0..<6 {
                await self?.refreshItems()
                if self?.thread.showsRing(of: id, since: since) != false { return }
                do { try await Task.sleep(for: .milliseconds(500)) } catch { return }
            }
        }
        return thread.showsRing(of: id, since: since)
    }

    /// Shows one exchange where it stands in the thread, reading the page that ends on it when this phone doesn't hold it.
    func openTurn(_ entry: Int, askedAt: Date?) async {
        thread.focusExchange(entryId: entry)
        guard let askedAt, thread.entry(number: entry) == nil else { return }
        let resetEpoch = hidden.resetEpoch
        do {
            let page = try await api.readLifeConversation(
                before: (askedAt + 1).formatted(.wire), beforeId: entry + 1, ifNot: nil)
            guard resetEpoch == hidden.resetEpoch, case .value(let read, _) = page else { return }
            thread.adoptFocusedExchange(read)
        } catch {
            return
        }
    }

    /// A tapped notification that opens the thread: fetches the exact exchange (by `pushId` when present,
    /// including exchanges older than the 3-day window) alongside the full thread read, revealing it cleanly.
    /// Returns the entry that asks for live voice now, if it is this one.
    @discardableResult
    func readForTap(pushId: String?, entryId: Int?, calendar: Calendar) async -> Int? {
        tapReads += 1
        defer { tapReads -= 1 }
        let resetEpoch = hidden.resetEpoch
        var liveVoiceAsk: Int?
        if let pushId, let target = pairedTarget {
            do {
                let focused = try await api.readLifeConversation(pushId: pushId, for: target, timeout: nil)
                guard resetEpoch == hidden.resetEpoch else { return nil }
                if let matched = focused.entries.first(where: { entryId == nil || $0.id == entryId }),
                    matched.asksForLiveVoice(at: now())
                {
                    liveVoiceAsk = matched.id
                }
                thread.adoptFocusedExchange(focused, calendar: calendar)
            } catch {
                // The full thread read below still shows the exchange when it is within the window.
            }
        }
        guard resetEpoch == hidden.resetEpoch else { return nil }
        await refreshItems()
        guard resetEpoch == hidden.resetEpoch else { return nil }
        if liveVoiceAsk == nil, let entryId,
            let entry = cards.read.value?.entries.first(where: { $0.id == entryId }),
            entry.asksForLiveVoice(at: now())
        {
            liveVoiceAsk = entry.id
        }
        if pushId != nil || entryId != nil {
            thread.resolvePendingExchangeReveal(calendar: calendar)
        }
        return liveVoiceAsk
    }

}
