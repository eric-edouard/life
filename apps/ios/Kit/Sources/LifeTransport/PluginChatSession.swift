import Foundation
import LifeWire
import Observation

@preconcurrency @MainActor @Observable public final class PluginChatSession {
    private struct PendingSend {
        let id: UUID
        let text: String
        let files: [PluginChat.OutboundFile]
        let isRetry: Bool
        var stoppedByOwner = false
        var restored = false
        let onRestore: (@MainActor () -> Void)?
        let onDrop: (@MainActor () -> Void)?
    }

    public let target: PairingTarget
    private let api: MCPLifeAPI?
    private let reconnectDelay: Duration
    public var chat: PluginChat
    public var draft = ""
    public var reply = ""
    public var problem: String?
    public var reconnecting = false
    public private(set) var gone = false
    public private(set) var busy = false
    public private(set) var deleting = false
    public private(set) var sending = false
    private var changedSwitches = false
    private var inFlight: PendingSend?
    private var uncertainSend: PendingSend?
    private var retryAttempt: (messageID: String, sendID: UUID)?
    private var sendGeneration = 0
    @ObservationIgnored private var sendTask: Task<Void, Never>?
    public private(set) var revision = 0
    public private(set) var resetCount = 0
    /// Called on Delete, session close, or `clearLocal()` so UI attachments drop their temp files immediately.
    @ObservationIgnored public var onClearLocal: (@MainActor () -> Void)?

    public init(
        _ chat: PluginChat, target: PairingTarget, api: MCPLifeAPI? = nil,
        reconnectDelay: Duration = .seconds(2)
    ) {
        self.chat = chat
        self.target = target
        self.api = api
        self.reconnectDelay = reconnectDelay
    }

    public var asksBeforeLeaving: Bool { !gone && !showsDeletion && (chat.asksBeforeLeaving || sending) }
    public var showsDeletion: Bool { deleting || chat.deletion != nil }

    public var switches: PluginChat.Switches {
        get { chat.switches }
        set {
            changedSwitches = true
            chat.switches = newValue
        }
    }

    /// Downloads a sent side-chat file to a temporary URL; caller deletes it once decoded.
    public func readFile(_ id: String) async -> URL? {
        guard let api else { return nil }
        do { return try await api.readPluginChatFile(id, for: target) } catch { return nil }
    }

    /// Cancels any running send first, then drops all unsent local draft words, files, and temporary references.
    public func clearLocal() {
        sendGeneration += 1
        sendTask?.cancel()
        sendTask = nil
        sending = false
        inFlight?.onDrop?()
        uncertainSend?.onDrop?()
        inFlight = nil
        uncertainSend = nil
        retryAttempt = nil
        draft = ""
        problem = nil
        onClearLocal?()
        resetCount += 1
    }

    public func follow() async {
        guard let api else { return }
        while !Task.isCancelled && !gone {
            do {
                let active = try await api.streamPluginChat(for: target) { [weak self] event in
                    guard let self, !Task.isCancelled else { return }
                    receive(event)
                }
                try Task.checkCancellation()
                if !active {
                    clearLocal()
                    gone = true
                    return
                }
                // An unavailable plugin has no empty state after deletion. A 204 closes its page.
                if let state = try await api.pluginChat(for: target) {
                    try Task.checkCancellation()
                    receive(.chat(state))
                } else if !Task.isCancelled {
                    clearLocal()
                    gone = true
                    return
                }
            } catch MCPError.refused(let words) {
                if !Task.isCancelled { problem = words }
            } catch {}
            guard !Task.isCancelled else { return }
            reconnecting = true
            do { try await Task.sleep(for: reconnectDelay) } catch { return }
        }
    }

    private func receive(_ event: PluginChat.Event) {
        reconnecting = false
        switch event {
        case .reply(let words):
            if chat.isReplying && !showsDeletion { reply = words }
        case .chat(var next):
            if deleting && next.deletion == nil && !next.messages.isEmpty { return }
            if next.deletion != nil || !next.messages.isEmpty { changedSwitches = false }
            if changedSwitches { next.switches = chat.switches }
            if !next.isReplying || next.messages != chat.messages { reply = "" }
            if next.deletion != nil || (next.messages.isEmpty && (showsDeletion || !chat.messages.isEmpty)) {
                clearLocal()
                deleting = false
            }
            if let retry = retryAttempt,
                next.messages.contains(where: { $0.by == "owner" && UUID(uuidString: $0.id) == retry.sendID })
            {
                retryAttempt = nil
            }
            if let pending = inFlight,
                next.messages.contains(where: { $0.by == "owner" && UUID(uuidString: $0.id) == pending.id })
            {
                sendGeneration += 1
                sendTask?.cancel()
                sendTask = nil
                pending.onDrop?()
                inFlight = nil
                uncertainSend = nil
                sending = false
                problem = nil
                chat = next
                return
            }
            if let uncertain = uncertainSend,
                next.messages.contains(where: { $0.by == "owner" && UUID(uuidString: $0.id) == uncertain.id })
            {
                if uncertain.restored { clearConfirmedDraft(uncertain.text) }
                uncertain.onDrop?()
                uncertainSend = nil
                problem = nil
                let shouldStop = uncertain.stoppedByOwner && next.isReplying
                chat = next
                if shouldStop { perform(.stop) }
                return
            }
            if sending && sendTask == nil && !next.isReplying {
                restoreInFlight()
                sending = false
                problem = "Couldn’t confirm the message. Try again."
            }
            chat = next
        }
    }

    private func clearConfirmedDraft(_ sentText: String) {
        guard !sentText.isEmpty else { return }
        if draft == sentText {
            draft = ""
        } else if draft.hasPrefix(sentText + "\n") {
            draft = String(draft.dropFirst(sentText.count + 1))
        }
    }

    private func restorePending(_ pending: PendingSend) {
        guard !pending.isRetry else { return }
        if !pending.text.isEmpty {
            draft = draft.isEmpty ? pending.text : "\(pending.text)\n\(draft)"
        }
        pending.onRestore?()
    }

    private func restoreInFlight() {
        guard var pending = inFlight else { return }
        inFlight = nil
        if !pending.restored {
            pending.restored = true
            restorePending(pending)
        }
        if uncertainSend?.id == pending.id {
            uncertainSend = pending
        }
    }

    private func restoreUncertainOnce() {
        guard var uncertain = uncertainSend, !uncertain.restored else { return }
        uncertain.restored = true
        uncertainSend = uncertain
        restorePending(uncertain)
    }

    public func send(
        _ text: String, files outboundFiles: [PluginChat.OutboundFile] = [],
        onRestore: (@MainActor () -> Void)? = nil, onDrop: (@MainActor () -> Void)? = nil
    ) {
        let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard chat.canSend, !busy, !sending, !showsDeletion, api != nil,
            !(trimmed.isEmpty && outboundFiles.isEmpty)
        else { return }
        if !chat.model.takesPictures && outboundFiles.contains(where: \.isImage) { return }
        let id =
            uncertainSend.flatMap { $0.text == text && $0.files == outboundFiles ? $0.id : nil } ?? UUID()
        let pending = PendingSend(
            id: id, text: text, files: outboundFiles, isRetry: false, stoppedByOwner: false, restored: false,
            onRestore: onRestore, onDrop: onDrop)
        sending = true
        draft = ""
        inFlight = pending
        uncertainSend = pending
        runSend(
            .send(
                id: id, text: text, model: chat.model.id, switches: switches,
                files: outboundFiles, again: nil))
    }

    /// Retries the last failed or stopped turn; keeps one id for the same message until confirmed or refused.
    public func retry() {
        guard let message = chat.retryMessage, chat.canSend, !busy, !sending, !showsDeletion, api != nil else {
            return
        }
        let hasFiles = !(message.files ?? []).isEmpty
        let id = retryAttempt.flatMap { $0.messageID == message.id ? $0.sendID : nil } ?? UUID()
        retryAttempt = (message.id, id)
        sending = true
        inFlight = PendingSend(id: id, text: "", files: [], isRetry: true, onRestore: nil, onDrop: nil)
        runSend(
            .send(
                id: id, text: hasFiles ? "" : message.text, model: chat.model.id, switches: switches,
                files: [], again: hasFiles ? message.id : nil))
    }

    /// Stops an in-flight send (calling stop + GET; restoring once if the id is absent, keeping `uncertainSend`
    /// with `stoppedByOwner` in case it lands later) or an active reply.
    public func stop() {
        if sending {
            guard let api else { return }
            sendGeneration += 1
            sendTask?.cancel()
            sendTask = nil
            sending = false
            if var pending = inFlight {
                pending.stoppedByOwner = true
                pending.restored = false
                uncertainSend = pending
                inFlight = nil
            }
            let gen = sendGeneration
            let stopID = uncertainSend?.id
            // A dead connection never holds his words back: they return after a second at most.
            Task {
                do { try await Task.sleep(for: .seconds(1)) } catch { return }
                if gen == sendGeneration, uncertainSend?.id == stopID { restoreUncertainOnce() }
            }
            Task {
                do { try await api.changePluginChat(.stop, for: target) } catch {}
                guard gen == sendGeneration else { return }
                do {
                    if let state = try await api.pluginChat(for: target) {
                        guard gen == sendGeneration else { return }
                        receive(.chat(state))
                        if uncertainSend?.id == stopID {
                            restoreUncertainOnce()
                        }
                    } else {
                        guard gen == sendGeneration else { return }
                        clearLocal()
                        gone = true
                    }
                } catch {
                    guard gen == sendGeneration else { return }
                    if uncertainSend?.id == stopID {
                        restoreUncertainOnce()
                    }
                    if reconnecting { revision += 1 }
                }
            }
            return
        }
        if chat.isReplying {
            perform(.stop)
        }
    }

    private func runSend(_ action: PluginChat.Action) {
        guard let api else { return }
        problem = nil
        sendGeneration += 1
        let gen = sendGeneration
        sendTask = Task {
            do {
                try await api.changePluginChat(action, for: target)
                guard gen == sendGeneration else { return }
                sendTask = nil
                if reconnecting { revision += 1 }
            } catch {
                guard gen == sendGeneration else { return }
                sendTask = nil
                if Task.isCancelled { return }
                restoreInFlight()
                sending = false
                if case MCPError.refused(let words) = error {
                    problem = words
                    uncertainSend = nil
                    retryAttempt = nil
                } else {
                    problem = "Couldn’t confirm that. Check the chat and try again."
                }
            }
        }
    }

    public func perform(_ action: PluginChat.Action) {
        guard let api else { return }
        if case .delete = action {
            guard !deleting else { return }
            clearLocal()
            deleting = true
        } else {
            guard !busy else { return }
        }
        busy = true
        problem = nil
        Task {
            defer { busy = false }
            do {
                try await api.changePluginChat(action, for: target)
                if case .delete = action {
                    // Another device may have already finished deleting; apply a fresh state so "Deleting…" can't stick.
                    do {
                        if let state = try await api.pluginChat(for: target) {
                            receive(.chat(state))
                        } else {
                            deleting = false
                            clearLocal()
                            gone = true
                        }
                    } catch {}
                }
                // If the stream was reconnecting, wake it now without tearing down a healthy stream.
                if reconnecting { revision += 1 }
            } catch {
                if case .delete = action { deleting = false }
                if case MCPError.refused(let words) = error {
                    problem = words
                } else {
                    problem = "Couldn’t confirm that. Check the chat and try again."
                }
            }
        }
    }
}
