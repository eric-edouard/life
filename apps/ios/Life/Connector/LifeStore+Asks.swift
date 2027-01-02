import Foundation
import LifeNavigation
import LifeTransport
import LifeUI
import LifeWire
import UIKit
import os

extension LifeStore {
    // MARK: Files

    /// Where the photos and files of his cards are kept on the phone: a folder per Life id, the file under its name, so
    /// Quick Look reads its type. A cache: the system may clear it, and a file then comes from Life again.
    nonisolated static func keptFile(_ file: ThreadFile) -> URL {
        let name = (file.name as NSString).lastPathComponent
        return URL.cachesDirectory.appending(path: "life-files").appending(path: file.id)
            .appending(path: name.isEmpty ? "file" : name)
    }

    nonisolated private static func removeTempFile(_ url: URL) {
        do {
            try FileManager.default.removeItem(at: url)
        } catch {
            // Best-effort cleanup of a stale-pairing temp file.
        }
    }

    /// Starts sending an attachment to Life's Mac, bound to the pairing active when it was picked (`target`), so a re-pair
    /// never uploads bytes to the new Mac. A chat's file then stays only on Life's Mac (SECURITY S1), and goes only if
    /// `chat` takes it; his asks' files keep a copy here for the thread.
    func upload(_ attachment: AskAttachment, for target: PairedLife?, isChat: Bool, chat: ChatRef?) {
        let life = target ?? pairedLife
        let (name, type, size) = (attachment.name, attachment.mime, attachment.upload.byteCount)
        uploads.start(attachment.upload, keptAt: isChat ? nil : { Self.keptFile($0) }) { [weak self] file, sent in
            guard let self, let life, life.generation == parties.generation.current else { throw MCPError.notPaired }
            let id = try await api.uploadFile(file, type: type, chat: chat, for: life.target, sent: sent)
            return ThreadFile(id: id, name: name, type: type, size: size)
        }
    }

    /// A file of his thread on the phone: the copy kept, else Life's, bound to the current pairing, then kept only
    /// if that pairing is still active. Nil when Life no longer has it or pairing changed mid-download.
    func fileOnPhone(_ file: ThreadFile) async -> URL? {
        guard let life = pairedLife else { return nil }
        let url = Self.keptFile(file)
        if FileManager.default.fileExists(atPath: url.path) { return url }
        guard let downloaded = try? await api.readFile(file.id, for: life.target) else { return nil }
        // Moved below; still there only when it was not kept.
        defer { try? FileManager.default.removeItem(at: downloaded) }
        guard life.generation == parties.generation.current, thread.holdsFile(file) else { return nil }
        try? FileManager.default.createDirectory(at: url.deletingLastPathComponent(), withIntermediateDirectories: true)
        try? FileManager.default.moveItem(at: downloaded, to: url)
        return FileManager.default.fileExists(atPath: url.path) ? url : nil
    }

    /// Fetches and independently verifies one private artifact preview over the paired channel, bound to the current
    /// pairing generation so a re-pair mid-download never shows a stale computer's artifact.
    func artifactPreview(_ ref: ArtifactRef) async -> ArtifactPreviewPayload? {
        guard let life = pairedLife else { return nil }
        do {
            let payload = try await api.readArtifactPreview(ref, for: life.target)
            guard life.generation == parties.generation.current else { return nil }
            return payload
        } catch {
            Logger(subsystem: "com.ericedouard.life", category: "artifact-preview")
                .error("Failed to read artifact preview: \(String(describing: type(of: error)))")
            return nil
        }
    }

    /// A file opened full page, on the phone: his ask's as `fileOnPhone(_:)` keeps it; a card's or a chat's read from Life
    /// once into its page's own files (`PageTempFiles`, deleted when the page closes), so nothing of a card or a chat outlives its page. Nil
    /// when Life has no file to give or the pairing changed mid-download.
    func fileOnPhone(_ item: FileItem, pageID: UUID) async -> URL? {
        do {
            switch item.source {
            case .ask(let file):
                guard let kept = await fileOnPhone(file) else { return nil }
                guard kept.pathExtension.isEmpty else { return kept }
                // A picture an agent made is kept as "picture": the page's copy takes the type its bytes say, or the
                // share sheet sees an unknown file and never offers Save Image.
                return try await PageTempFiles.shared.file(
                    "ask:\(file.id)", named: item.name, page: pageID,
                    download: {
                        let copy = URL.temporaryDirectory.appending(path: UUID().uuidString)
                        try FileManager.default.copyItem(at: kept, to: copy)
                        return copy
                    })
            case .card(let card, let index):
                guard let life = pairedLife else { return nil }
                return try await PageTempFiles.shared.file(
                    "\(card)/\(index)", named: item.name, page: pageID,
                    download: {
                        let file = try await api.readCardFile(card, index: index, thumb: false, for: life.target)
                        guard life.generation == parties.generation.current else {
                            Self.removeTempFile(file)
                            throw CancellationError()
                        }
                        return file
                    })
            case .requestFile(let card, let file):
                guard let life = pairedLife else { return nil }
                return try await PageTempFiles.shared.file(
                    "req:\(card)/\(file.id)", named: item.name, page: pageID,
                    download: {
                        let downloaded = try await api.readFile(file.id, for: life.target)
                        guard life.generation == parties.generation.current else {
                            Self.removeTempFile(downloaded)
                            throw CancellationError()
                        }
                        return downloaded
                    })
            case .reviewFile(let card, let index, let sha256):
                guard let life = pairedLife else { return nil }
                return try await PageTempFiles.shared.file(
                    "review:\(card)/\(index)/\(sha256)", named: item.name, page: pageID,
                    download: {
                        let downloaded = try await api.readReviewFile(
                            card, index: index, thumb: false, for: life.target)
                        guard life.generation == parties.generation.current else {
                            Self.removeTempFile(downloaded)
                            throw CancellationError()
                        }
                        return downloaded
                    })
            case .chat(let token):
                let generation = parties.generation.current
                return try await PageTempFiles.shared.file(token, named: item.name, page: pageID) {
                    let data = try await messaging.readChatFile(token: token, form: .full)
                    guard generation == parties.generation.current else { throw CancellationError() }
                    return data
                }
            case .pluginChat(let file):
                guard let life = pairedLife, let api = api as? MCPLifeAPI else { return nil }
                return try await PageTempFiles.shared.file(
                    "plugin-chat:\(file.id)", named: item.name, page: pageID,
                    download: {
                        let downloaded = try await api.readPluginChatFile(file.id, for: life.target)
                        guard life.generation == parties.generation.current else {
                            Self.removeTempFile(downloaded)
                            throw CancellationError()
                        }
                        return downloaded
                    })
            }
        } catch {
            return nil
        }
    }

    /// A draft's thumbnails (`DraftView`): a chat file's `thumb` form by its token, a draft's own file's by its card and
    /// index (a video's poster frame), each bound to the pairing it was asked under and decoded small. Nil when Life has none to give.
    var draftThumbnails: DraftThumbnails {
        DraftThumbnails { [weak self] source in
            guard let self, let life = pairedLife else { return nil }
            do {
                switch source {
                case .chatFile(let token):
                    let data = try await messaging.readChatFile(token: token, form: .thumb)
                    guard life.generation == parties.generation.current else { return nil }
                    return await ImageDecoding.image(data, maxPixels: 512)
                case .draftFile(let card, let index):
                    let file = try await api.readCardFile(card, index: index, thumb: true, for: life.target)
                    defer { try? FileManager.default.removeItem(at: file) }
                    guard life.generation == parties.generation.current else { return nil }
                    return await ImageDecoding.image(at: file, maxPixels: 512)
                case .requestFile(let id):
                    let file = try await api.readFile(id, for: life.target)
                    defer { Self.removeTempFile(file) }
                    guard life.generation == parties.generation.current else { return nil }
                    return await ImageDecoding.image(at: file, maxPixels: 512)
                case .reviewFile(let card, let index, _):
                    let file = try await api.readReviewFile(card, index: index, thumb: true, for: life.target)
                    defer { Self.removeTempFile(file) }
                    guard life.generation == parties.generation.current else { return nil }
                    return await ImageDecoding.image(at: file, maxPixels: 512)
                }
            } catch {
                // No picture to give: the tile stays as it is drawn, waiting.
                return nil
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

    // MARK: Asks

    /// Opens a notification's card without a read (cached read, held push, or notification payload) and holds it.
    func holdNotifiedAsk(pushId: String, kept: String?, origin: String?, client: String?) -> RequestThreadItem? {
        cards.notifiedAsk(
            pushId: pushId, kept: kept, origin: origin, client: client, pairedWith: pairedTarget, at: now())
    }

    /// Resolves a notification card from Life when not yet cached, refreshing the thread and falling back to direct
    /// fetch. Rejects an explicitly mismatched `(origin, client)` stamp before touching cache or network, and combines
    /// both reads' outcomes via `LifeLinkRead.combineNotificationMiss(targeted:thread:)` so a confirmed absence never
    /// promises reconnect while an offline failure retries on reconnect.
    func resolveNotifiedAsk(
        pushId: String, kept: String?, origin: String?, client: String? = nil,
        skipTargetedRead: Bool = false
    ) async -> LifeLinkRead.Resolution {
        if PairingStamp(life: origin, client: client).isMismatched(pairedLife) {
            return .notFound
        }
        let at = now()
        let startPairing = cards.pairing
        // The card's own read (one card) and the whole thread's go side by side: the card shows as soon as its read lands.
        let whole = Task { await refreshItemsChecked() }
        let targeted: OwnerRequestNotification.Lookup
        if skipTargetedRead,
            let held = cards.notifiedAsk(
                pushId: pushId, kept: kept, origin: origin, client: client,
                pairedWith: pairedTarget, at: at, clearNaming: false)
        {
            _ = await whole.value
            guard cards.pairing == startPairing else { return .stalePairing }
            return cards.isWithdrawn(held.ref) ? .notFound : .ask(held.ref)
        }
        if let paired = pairedLife {
            targeted = await OwnerRequestNotification.lookup(
                pushId: pushId, kept: kept, life: origin, client: client,
                pairedWith: paired.target, readPush: readNotifiedPush(pushId))
            if case .found(let ownerRequest) = targeted, paired.generation == parties.generation.current {
                return cards.hold(RequestThreadItem(requestForOwner: ownerRequest), at: at)
                    ? .ask(ownerRequest.ref) : .notFound
            }
        } else {
            targeted = .notFound
        }
        let outcome = await whole.value
        guard cards.pairing == startPairing else { return .stalePairing }
        let matchedAsk = cards.read.value?.cards.first {
            $0.openPushId == pushId || $0.requestForOwner?.pushId == pushId
        }
        let threadRef = matchedAsk?.requestForOwner != nil ? matchedAsk?.ref : nil
        let threadUnreadable = matchedAsk != nil && matchedAsk?.requestForOwner == nil
        return LifeLinkRead.finalizeNotificationMiss(
            targeted: targeted, thread: outcome, threadRef: threadRef,
            threadUnreadable: threadUnreadable)
    }

    // MARK: Notifications

    /// The card a notification names, as the Life paired now has it (`OwnerRequestNotification.card`): every answer from a
    /// notification's button cards it first, so none reaches another Life's card.
    func notifiedCard(
        pushId: String, kept: String?, life: String?, client: String? = nil
    ) async -> (requestForOwner: RequestForOwner, life: PairedLife)? {
        guard let paired = pairedLife,
            let ownerRequest = await OwnerRequestNotification.card(
                pushId: pushId, kept: kept, life: life, client: client,
                pairedWith: paired.target, readPush: readNotifiedPush(pushId))
        else { return nil }
        return (ownerRequest, paired)
    }

    /// A draft-ready card tap's read (`DraftLandingPage`): `notifiedCard`'s lookup with its miss kept, so a Mac out of
    /// reach waits for reach rather than opening the card. Holds the resolved card in memory (never on disk) so the
    /// landing view renders immediately without a second targeted fetch.
    func lookUpNotifiedCard(pushId: String, life: String?, client: String?) async -> OwnerRequestNotification.Lookup {
        guard let paired = pairedLife else { return .notFound }
        // Capture `at` before awaiting so a withdrawal recorded during the fetch is never overwritten (`PushedCards`).
        let at = now()
        let result = await OwnerRequestNotification.lookup(
            pushId: pushId, kept: nil, life: life, client: client,
            pairedWith: paired.target, readPush: readNotifiedPush(pushId))
        if case .found(let ownerRequest) = result {
            guard paired.generation == parties.generation.current else { return .notFound }
            guard cards.hold(RequestThreadItem(requestForOwner: ownerRequest), at: at) else { return .notFound }
        }
        return result
    }

    /// A push's card read from the Life paired now, its answer noted on the reach seam (`readNotingReach`).
    private func readNotifiedPush(_ pushId: String) -> @Sendable (PairingTarget) async throws -> String {
        { [api] target in
            try await self.readNotingReach {
                try await api.readPendingOwnerRequests(pushId: pushId, for: target)
            }
        }
    }

    /// Resolves an appointment notification's live record when the extension's cached read was missing or unreadable.
    internal func readNotifiedAppointment(
        pushId: String, kept: String?, origin: String?, client: String?
    ) async -> Result<Appointment, MCPError> {
        let stamp = PairingStamp(life: origin, client: client)
        guard let paired = pairedLife else { return .failure(.notPaired) }
        guard stamp.matches(paired) || (origin == nil && client == nil) else {
            return .failure(.failed("This notification is from a different computer."))
        }
        if let kept {
            do { return .success(try Appointment.parsed(kept)) } catch {}
        }
        guard !pushId.isEmpty else { return .failure(.failed("Life couldn’t find that appointment’s details.")) }
        do {
            let text: String = try await readNotingReach { [api] in
                try await api.readAppointment(.pushId(pushId), for: paired.target, timeout: nil)
            }
            guard paired.generation == parties.generation.current else { return .failure(.notPaired) }
            return .success(try Appointment.parsed(text))
        } catch {
            return .failure(MCPError.of(error))
        }
    }
}
