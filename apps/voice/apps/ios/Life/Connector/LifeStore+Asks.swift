import Foundation
import LifeConnector

extension LifeStore {
    // MARK: Files

    /// Where the photos and files of his asks are kept on the phone: a folder per Life id, the file under its name, so
    /// Quick Look reads its type. A cache: the system may clear it, and a file then comes from Life again.
    static func keptFile(_ file: ThreadFile) -> URL {
        let name = (file.name as NSString).lastPathComponent
        return URL.cachesDirectory.appending(path: "life-files").appending(path: file.id)
            .appending(path: name.isEmpty ? "file" : name)
    }

    /// Keeps a photo's or file's bytes on Life's Mac, and optionally a copy here (`keepLocal`): the file his next ask
    /// carries. Bound to the pairing active when picked (`target`) so a re-pair never uploads bytes to the new Mac or
    /// caches an old response.
    func upload(
        _ data: Data, name: String, type: String, for target: PairedLife? = nil, keepLocal: Bool = true
    ) async throws -> ThreadFile {
        guard let life = target ?? pairedLife, life.generation == parties.generation.current else {
            throw MCPError.notPaired
        }
        let id = try await api.uploadFile(data, type: type, at: life.origin, clientID: life.clientID)
        guard life.generation == parties.generation.current else { throw MCPError.notPaired }
        let file = ThreadFile(id: id, name: name, type: type, size: data.count)
        if keepLocal { keep(data, as: file) }
        return file
    }

    /// Writes the phone-local cache copy of an uploaded attachment once the composer tray accepts it.
    func keepLocalCopy(_ data: Data, as file: ThreadFile) { keep(data, as: file) }

    /// A file of his thread on the phone: the copy kept, else Life's bytes bound to the current pairing, then kept only
    /// if that pairing is still active. Nil when Life no longer has it or pairing changed mid-download.
    func fileOnPhone(_ file: ThreadFile) async -> URL? {
        guard let life = pairedLife else { return nil }
        let url = Self.keptFile(file)
        if FileManager.default.fileExists(atPath: url.path) { return url }
        guard
            let data = try? await api.readFile(file.id, at: life.origin, clientID: life.clientID),
            life.generation == parties.generation.current
        else { return nil }
        keep(data, as: file)
        return url
    }

    /// A file opened full page, on the phone: his ask's as `fileOnPhone(_:)` keeps it; a card's or a chat's read from Life
    /// once into its page's own files (`PageTempFiles`, deleted when the page closes), so nothing of a card or a chat outlives its page. Nil
    /// when Life has no file to give or the pairing changed mid-download.
    func fileOnPhone(_ presentation: FilePresentation, pageID: UUID) async -> URL? {
        switch presentation.source {
        case .ask(let file): return await fileOnPhone(file)
        case .card(let card, let index):
            guard let life = pairedLife else { return nil }
            return try? await PageTempFiles.shared.file("\(card)/\(index)", named: presentation.name, page: pageID) {
                let data = try await api.readCardFile(card, index: index, at: life.origin, clientID: life.clientID)
                guard life.generation == parties.generation.current else { throw CancellationError() }
                return data
            }
        case .chat(let token):
            let generation = parties.generation.current
            return try? await PageTempFiles.shared.file(token, named: presentation.name, page: pageID) {
                let data = try await messaging.readChatFile(token: token, form: .full)
                guard generation == parties.generation.current else { throw CancellationError() }
                return data
            }
        }
    }

    /// Drops the phone's copies of files no entry of his thread shows any more (his deletion takes them back), but
    /// `ids`: those shown and those waiting in the tray.
    func dropFiles(except ids: Set<String>) {
        let folder = URL.cachesDirectory.appending(path: "life-files")
        for id in (try? FileManager.default.contentsOfDirectory(atPath: folder.path)) ?? [] where !ids.contains(id) {
            try? FileManager.default.removeItem(at: folder.appending(path: id))
        }
    }

    private func keep(_ data: Data, as file: ThreadFile) {
        let url = Self.keptFile(file)
        try? FileManager.default.createDirectory(at: url.deletingLastPathComponent(), withIntermediateDirectories: true)
        try? data.write(to: url, options: .atomic)
    }

    // MARK: Asks

    /// "How am I doing?" once a day: the first closed ask that offers it today keeps it, across launches.
    func isRatingOffered(on ref: String) -> Bool {
        let defaults = UserDefaults.standard
        guard defaults.string(forKey: Self.ratingDayKey) == ratingDay else { return true }
        return defaults.string(forKey: Self.ratingRefKey) == ref
    }

    func keepRatingOffered(on ref: String) {
        UserDefaults.standard.set(ratingDay, forKey: Self.ratingDayKey)
        UserDefaults.standard.set(ref, forKey: Self.ratingRefKey)
    }

    private var ratingDay: String { now().formatted(.iso8601.year().month().day()) }
    private static let ratingDayKey = "ratingDay", ratingRefKey = "ratingRef"

    /// Instant synchronous lookup for a notification card (cached inbox, held push, or notification payload).
    func cachedNotifiedAsk(
        pushId: String, kept: String?, origin: String?, client: String? = nil, clearNaming: Bool = true
    ) -> ThreadAsk? {
        asks.notifiedAsk(
            pushId: pushId, kept: kept, origin: origin, client: client,
            pairedWith: pairedOrigin, clientID: pairedClientID, at: now(), clearNaming: clearNaming)
    }

    /// Resolves a notification card from Life when not yet cached, refreshing the inbox and falling back to direct
    /// fetch. Rejects an explicitly mismatched `(origin, client)` stamp before touching cache or network, and combines
    /// both reads' outcomes via `LifeLinkRead.combineNotificationMiss(targeted:thread:)` so a confirmed absence never
    /// promises reconnect while an offline failure retries on reconnect.
    func resolveNotifiedAsk(
        pushId: String, kept: String?, origin: String?, client: String? = nil
    ) async -> LifeLinkRead.Resolution {
        if DecisionNotification.isMismatchedStamp(
            life: origin, client: client, pairedWith: pairedOrigin, clientID: pairedClientID)
        {
            return .notFound
        }
        let at = now()
        let startPairing = asks.pairing
        // The card's own read (one card) and the whole thread's go side by side: the card shows as soon as its read lands.
        let whole = Task { await refreshItemsChecked() }
        let targeted: DecisionNotification.Lookup
        if let paired = pairedLife {
            let currentClient = pairedClientID
            targeted = await DecisionNotification.lookup(
                pushId: pushId, kept: kept, life: origin, client: client,
                pairedWith: paired.origin, clientID: currentClient,
                readPush: { [api] in try await api.readInbox(pushId: pushId, at: $0, clientID: currentClient) })
            if case .found(let decision) = targeted, paired.generation == parties.generation.current {
                return asks.hold(ThreadAsk(decision: decision), at: at) ? .ask(decision.ref) : .notFound
            }
        } else {
            targeted = .notFound
        }
        let outcome = await whole.value
        guard asks.pairing == startPairing else { return .stalePairing }
        let matchedAsk = asks.items.value?.asks.first { $0.openPushId == pushId || $0.decision?.pushId == pushId }
        let threadRef = matchedAsk?.decision != nil ? matchedAsk?.ref : nil
        let threadUnreadable = matchedAsk != nil && matchedAsk?.decision == nil
        let cachedRef: String? =
            if case .notFound = targeted {
                nil
            } else if case .succeeded = outcome {
                nil
            } else {
                asks.cachedNotifiedAskRef(
                    pushId: pushId, kept: kept, origin: origin, client: client,
                    pairedWith: pairedOrigin, clientID: pairedClientID)
            }
        return LifeLinkRead.finalizeNotificationMiss(
            targeted: targeted, thread: outcome, threadRef: threadRef,
            threadUnreadable: threadUnreadable, cachedRef: cachedRef)
    }

    // MARK: Notifications

    /// The card a notification names, as the Life paired now has it (`DecisionNotification.card`): every answer from a
    /// notification's button asks it first, so none reaches another Life's card.
    func notifiedCard(
        pushId: String, kept: String?, life: String?, client: String? = nil
    ) async -> (decision: Decision, life: PairedLife)? {
        guard let paired = pairedLife else { return nil }
        let currentClient = pairedClientID
        guard
            let decision = await DecisionNotification.card(
                pushId: pushId, kept: kept, life: life, client: client,
                pairedWith: paired.origin, clientID: currentClient,
                readPush: { [api] in try await api.readInbox(pushId: pushId, at: $0, clientID: currentClient) })
        else { return nil }
        return (decision, paired)
    }
}
