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
    func refreshInstructions() async { _ = await rereadInstructions() }

    /// The instructions read again; false when Life didn't answer, so what is held may be old.
    func rereadInstructions() async -> Bool {
        await read(instructionsStore) { [api] in
            try await api.readInstructions(history: true, ifNot: $0)
        } == .succeeded
    }

    func refreshRegisteredAgents() async {
        await read(agentsStore) { [api] in try await api.readRegisteredAgents(ifNot: $0) }
    }

    func refreshAgentWork() async {
        let includeHidden = hidden.showsHiddenInLife
        let resetEpoch = hidden.resetEpoch
        if await read(
            agentWorkStore,
            fetch: { [api, includeHidden] in try await api.readAgentWork(ifNot: $0, includeHidden: includeHidden) }
        ) == .succeeded, resetEpoch == hidden.resetEpoch, includeHidden == hidden.showsHiddenInLife {
            publishHomeWork()
        }
    }

    /// Reads the thread again while it waits on what no push brings (`LifeThread.rereadsEvery`, looked at
    /// every 2 s), while the app is in front.
    func followThread() async {
        while !Task.isCancelled {
            do { try await Task.sleep(for: .seconds(thread.rereadsEvery ?? 2)) } catch { return }
            if thread.rereadsEvery != nil { _ = await refreshItemsChecked(onlyNews: true) }
        }
    }

    /// Reads his workers' progress while the app is in front: every 10 s while one runs, every 30 s otherwise. Never in
    /// the background (the caller's task ends there).
    func followAgentWork() async {
        while !Task.isCancelled {
            await refreshAgentWork()
            let isRunning = agentWork.value.map { !$0.running.isEmpty } ?? false
            do {
                try await Task.sleep(for: .seconds(isRunning ? 10 : 30))
            } catch {
                return
            }
        }
    }

    @discardableResult
    func read<Value: Sendable & NamesParties>(
        _ store: ReadStore<Value>, key: String = "", keep: (@MainActor (String, Date) async -> Void)? = nil,
        received: @MainActor @escaping (Value) -> Void = { _ in },
        fetch: @escaping @Sendable (String?) async throws -> VersionedReadResponse<Value>
    ) async -> ReadOutcome {
        await store.read(key: key, now: now, fetch: fetch, keep: keep) { [self] event, asked in
            recordConnection(event, asked: asked)
            noteReadLatency(event, asked: asked)
            if case .succeeded(let value, _) = event {
                received(value)
                let pictures = parties.remember(value.parties, at: asked, pairing: parties.generation.current)
                if let view = value as? SettingsView {
                    appliesSettings(view)
                    updateBadge()
                    publishHomeCards()
                    publishHomeWork()
                }
                // A face's first picture reaches the widget once it is on this phone.
                if value is ThreadRead, let pictures {
                    Task {
                        await pictures.value
                        publishHomeCards()
                    }
                }
            }
        }
    }

    @discardableResult
    func read<Value: ParsedRead & NamesParties>(
        _ store: ReadStore<Value>, key: String, target: PairingTarget,
        fetch: @escaping @Sendable (String?) async throws -> String
    ) async -> ReadOutcome {
        await read(store, key: key, target: target, parse: Value.parsed, fetch: fetch)
    }

    @discardableResult
    func read<Value: Sendable & NamesParties>(
        _ store: ReadStore<Value>, key: String, target: PairingTarget,
        parse: @escaping @Sendable (String) throws -> Value,
        keep: (@MainActor (String, Date) async -> Void)? = nil,
        fetch: @escaping @Sendable (String?) async throws -> String
    ) async -> ReadOutcome {
        await store.read(key: key, now: now, parse: parse, fetch: fetch, keep: keep) { [self] event, asked in
            recordConnection(event, asked: asked)
            noteReadLatency(event, asked: asked)
            if case .succeeded(let value, _) = event {
                parties.remember(value.parties, at: asked, pairing: parties.generation.current)
                if let view = value as? SettingsView {
                    appliesSettings(view)
                    updateBadge()
                    publishHomeCards()
                    publishHomeWork()
                }
                // With the page, never after: its rows draw from these.
                if let matter = value as? Matter { cards.keep(matterChecks: matter.requestsForOwner, of: key) }
            }
        }
    }

    /// A `life:` link's page (`fetch`), kept in `links[ref]`, bound to `target`.
    func fetch(_ ref: String, for target: PairingTarget? = nil) async {
        guard let bound = target ?? pairedTarget else { return }
        if hidden.hiddenInLife.hides(ref: ref) { hidden.noteHiddenRead() }
        await read(linksStore, key: ref, target: bound, parse: { LifeLinkRead($0, ref: ref) }) { [api] _ in
            try await api.fetch(ref, for: bound)
        }
    }

    /// A read made outside the store's own (a draft-ready tap's): its answer still says whether Life could be reached.
    func readNotingReach<T: Sendable>(_ read: @Sendable () async throws -> T) async throws -> T {
        let asked = now()
        do {
            let value = try await read()
            recordConnection(ReadState<Bool>.Event.succeeded(true, asked), asked: asked)
            return value
        } catch {
            recordConnection(ReadState<Bool>.Event.failed(MCPError.of(error)), asked: asked)
            throw error
        }
    }

    func recordConnection<V: Sendable>(_ event: ReadState<V>.Event, asked: Date) {
        if reachability.recordConnection(event, asked: asked) {
            if reachability.isUnknownPhone { messaging.codes.revoke() }
            noteReach()
        }
        tellAskOutOfReach(triedAt: reachability.lastAsked)
    }

    func noteReadLatency<Value: Sendable>(
        _ event: ReadState<Value>.Event, surface: String? = nil, asked: Date
    ) {
        let outcome: String
        switch event {
        case .succeeded: outcome = "ok"
        case .failed(.timedOut): outcome = "timeout"
        case .failed(.cancelled), .started: return
        case .failed: outcome = "error"
        }
        reportReadLatency(
            surface: surface ?? Self.readSurface(for: Value.self),
            durationSeconds: now().timeIntervalSince(asked),
            outcome: outcome)
    }

    private static func readSurface<Value>(for _: Value.Type) -> String {
        if Value.self == ThreadRead.self { return "ask_life" }
        if Value.self == SettingsView.self || Value.self == IntegrationList.self
            || Value.self == InstructionsView.self || Value.self == RegisteredAgents.self
            || Value.self == ConnectedLives.self
        {
            return "settings"
        }
        if Value.self == Matter.self { return "matter" }
        if Value.self == PersonNow.self || Value.self == ReachPage.self || Value.self == PeopleList.self {
            return "person"
        }
        if Value.self == AgentWorkNow.self { return "activity" }
        if Value.self == ComputerLoad.self || Value.self == ScreenToday.self { return "computer_screen" }
        return "other"
    }

    /// The post of the "Hey Life" wake at `start` failed: with Life out of reach already, it still is. As for a read
    /// (`LifeConnection.note`), an answer, a cancel or a 5xx says nothing of that; nor does it of a newer wake.
    func wakeNotPosted(_ error: any Error, start: Date) {
        switch MCPError.of(error) {
        case .unreachable, .offline, .unknownPhone: tellAskOutOfReach(triedAt: start)
        default: return
        }
    }

    /// Life out of reach a while (`HeyLifeEnd.holds`) while a "Hey Life" ask waits on it: its words reach Life only once
    /// Life is back. `triedAt`: the newest try; no network path is known without one.
    func tellAskOutOfReach(triedAt: Date) {
        guard isOutOfReach, let since = outOfReachSince else { return }
        thread.outOfReach(reach: reach, since: since, triedAt: hasPath ? triedAt : now())
    }

    /// The count of cards waiting on him (never counting hidden subjects), once a read says it.
    func updateBadge() {
        let hiddenState = hidden.hiddenInLife
        let isDiscarded = { [self] (card: RequestForOwner) in
            isDraftDiscarded(card.ref, cardVersion: card.cardVersion, options: card.options)
        }
        if let count = cards.waitingCount(isDiscarded: isDiscarded, isHidden: { hiddenState.hides(card: $0) }) {
            setBadge(count)
        }
    }

}
