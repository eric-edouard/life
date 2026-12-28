import Foundation
import LifeTransport
import LifeWire
import Observation

@MainActor @Observable final class PluginChatSession {
    let target: PairingTarget?
    private let api: MCPLifeAPI?
    var chat: PluginChat
    var draft = ""
    var reply = ""
    var problem: String?
    var reconnecting = false
    private(set) var gone = false
    private(set) var busy = false
    private(set) var deleting = false
    private(set) var sending = false
    private var changedSwitches = false
    private var uncertainSend: (text: String, id: UUID)?
    private(set) var revision = 0

    init(_ chat: PluginChat, api: MCPLifeAPI? = nil, target: PairingTarget? = nil) {
        self.chat = chat
        self.api = api
        self.target = target
    }

    var asksBeforeLeaving: Bool { !gone && !showsDeletion && (chat.asksBeforeLeaving || sending) }
    var showsDeletion: Bool { deleting || chat.deletion != nil }

    var switches: PluginChat.Switches {
        get { chat.switches }
        set {
            changedSwitches = true
            chat.switches = newValue
        }
    }

    func follow() async {
        guard let api, let target else { return }
        while !Task.isCancelled && !gone {
            do {
                try await api.streamPluginChat(for: target) { [weak self] event in
                    guard let self, !Task.isCancelled else { return }
                    receive(event)
                }
                try Task.checkCancellation()
                // An unavailable plugin has no empty state after deletion. A 204 closes its page.
                if let state = try await api.pluginChat(for: target) {
                    try Task.checkCancellation()
                    receive(.chat(state))
                } else if !Task.isCancelled {
                    gone = true
                    return
                }
            } catch MCPError.refused(let words) {
                if !Task.isCancelled { problem = words }
            } catch {}
            guard !Task.isCancelled else { return }
            reconnecting = true
            do { try await Task.sleep(for: .seconds(2)) } catch { return }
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
                draft = ""
                sending = false
                uncertainSend = nil
                problem = nil
                deleting = false
            }
            if let pending = uncertainSend,
                next.messages.contains(where: { $0.by == "owner" && UUID(uuidString: $0.id) == pending.id })
            {
                if draft == pending.text { draft = "" }
                uncertainSend = nil
                sending = false
                problem = nil
            } else if sending && !busy && !next.isReplying {
                sending = false
                problem = "Couldn’t confirm the message. Try again."
            }
            chat = next
        }
    }

    func send(_ text: String) {
        guard chat.canSend, !busy, !sending, !showsDeletion, api != nil,
            !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
        else { return }
        let id = uncertainSend.flatMap { $0.text == text ? $0.id : nil } ?? UUID()
        sending = true
        uncertainSend = (text, id)
        perform(.send(id: id, text: text, model: chat.model.id, switches: switches))
    }

    func perform(_ action: PluginChat.Action) {
        guard !busy, let api, let target else { return }
        busy = true
        problem = nil
        if case .delete = action { deleting = true }
        Task {
            defer { busy = false }
            do {
                try await api.changePluginChat(action, for: target)
                // Ask for a fresh first frame even if the stream dropped during the POST.
                revision += 1
            } catch {
                if case .delete = action { deleting = false }
                sending = false
                if case MCPError.refused(let words) = error {
                    problem = words
                    if case .send = action { uncertainSend = nil }
                } else {
                    problem = "Couldn’t confirm that. Check the chat and try again."
                }
            }
        }
    }
}
