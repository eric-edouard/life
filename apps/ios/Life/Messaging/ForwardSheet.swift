import LifeMessaging
import LifeReadState
import LifeThreadState
import LifeWire
import LifeUI
import SwiftUI

/// What Forward… forwards: one message, as its page holds it.
struct ForwardPresentation {
    let message: ChatMessage
}

/// Forward… (§10.5), a sheet from a long-pressed message: his chats, searchable by name, then the one he picks as its
/// `ForwardPreview`. The preview reads that chat's newest message as it opens; Send asks the forward card seen up to it
/// (`MessagingStore.forward`), and a refusal (the message changed) reads the newest again for him to check and send.
struct ForwardSheet: View {
    let presentation: ForwardPresentation
    /// Reads how he signs in to a network again.
    let refreshIntegrations: () async -> Void
    /// Closes the sheet once it went.
    let close: () -> Void
    @Environment(LifeReachability.self) private var reachability
    @Environment(MessagingStore.self) private var messaging
    @Environment(OutsideThreadDoor.self) private var door
    @Namespace private var zoom
    @State private var query = ""

    /// His chats by name; a person's merged chats forward into the one he wrote in last.
    private var chats: [(row: ChatRow, into: ChatRef)] {
        messaging.list.rows.compactMap { row in
            guard query.isEmpty || row.name.localizedStandardContains(query),
                let into = row.ref ?? row.merged?.max(by: { $0.last.at < $1.last.at })?.ref
            else { return nil }
            return (row, into)
        }
    }

    var body: some View {
        PageRouter(path: Binding(get: { door.forwardPath }, set: { door.forwardPath = $0 })) {
            List {
                ForEach(chats, id: \.into) { chat in
                    NavigationLink(value: chat.into) {
                        ForwardRow(
                            avatar: chat.row.face, network: chat.into.source)
                    }
                    .matchedTransitionSource(id: chat.into, in: zoom)
                    .listRowBackground(Palette.bg)
                }
            }
            .listStyle(.plain)
            .overlay { if chats.isEmpty { empty } }
            .navigationTitle("Forward")
            .navigationBarTitleDisplayMode(.inline)
            .searchable(text: $query, placement: .navigationBarDrawer(displayMode: .always), prompt: "Search chats")
            .navigationDestination(for: ChatRef.self) { into in
                ForwardStep(
                    message: presentation.message,
                    into: into,
                    name: chats.first { $0.into == into }?.row.name ?? NetworkName.name(into.source),
                    refreshIntegrations: refreshIntegrations, close: close
                )
                .navigationTransition(.zoom(sourceID: into, in: zoom))
            }
        }
        .presentationDragIndicator(.visible)
    }

    @ViewBuilder private var empty: some View {
        if reachability.isOutOfReach, messaging.list.rows.isEmpty {
            MessagingOutOfReach().padding(Metrics.gutter)
        } else if messaging.list.rows.isEmpty, case .failed(let why) = messaging.list.read.phase {
            PageLoadNotice.failed(why) { Task { await messaging.list.refresh() } }
                .padding(.horizontal, Metrics.Spacing.l)
                .frame(maxHeight: .infinity, alignment: .top)
        } else if messaging.list.rows.isEmpty {
            PageLoading()
        } else {
            ChatListEmpty(title: "No chat named “\(query)”", message: "Try another name", mark: .search)
        }
    }
}

/// The picked chat's preview: its newest message read again, then Send.
private struct ForwardStep: View {
    let message: ChatMessage
    let into: ChatRef
    let name: String
    let refreshIntegrations: () async -> Void
    let close: () -> Void
    @Environment(ReadStore<IntegrationList>.self) private var integrations
    @Environment(ThreadRequests.self) private var cards
    @Environment(LifeReachability.self) private var reachability
    @Environment(MessagingStore.self) private var messaging
    /// The chat's newest second, newest first, read as the preview opens: nil while it is read, empty for a chat with
    /// none.
    private var newest: [ChatMessage]? { messaging.forwardReads[into.description].value }
    @State private var refusal: String?
    @State private var isSending = false
    /// Still the page in front: a send ending after he left closes nothing else.
    @State private var isShown = true

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: Metrics.Spacing.l) {
                MessagingOutOfReach()
                ForwardPreview(
                    chatName: name, network: into.source, lastLine: lastLine, unread: unread,
                    readAgain: readAgain,
                    words: message.text.isEmpty ? nil : message.text,
                    files: message.files.map { $0.name ?? ChatPage.word(of: $0.kind) }, look: .of(into.source),
                    refusal: isUnsure && !isSending
                        ? PhoneCopy.mayHaveGoneLine(NetworkName.name(into.source)) : refusal,
                    isSending: isSending, canSend: canSend && !isUnsure, blocked: blocked, recovery: recovery,
                    send: send)
            }
            .padding(.horizontal, Metrics.gutter).padding(.vertical, Metrics.Spacing.m)
        }
        .navigationBarTitleDisplayMode(.inline)
        .onAppear { isShown = true }
        .onDisappear { isShown = false }
        .task(id: reachability.isOutOfReach) { if newest == nil { await readNewest() } }
        .task(id: blocker) { if blocker == .signedOut { await refreshIntegrations() } }
        // Signed in again: what was written meanwhile shows before he taps Send.
        .onChange(of: canSend) { _, now in if now { readAgain() } }
    }

    private var canSend: Bool { messaging.canSend(in: .chat(into), through: into.source) }
    /// A forward under way or that may have gone is only checked, never sent again.
    private var isUnsure: Bool { messaging.isUnsureForward(message, into: into) }
    private var blocker: SendBlocker? {
        isUnsure ? nil : messaging.sendBlocker(through: into.source, in: .chat(into))
    }
    private var blocked: String? {
        blocker.flatMap { _ in messaging.whyNotSendDraft(through: into.source, in: .chat(into)) }
    }
    /// Each opens over this sheet and comes back to it.
    private var recovery: SendRecovery? {
        guard blocker != nil else { return nil }
        return messaging.sendRecovery(
            through: into.source, in: .chat(into), integrations: integrations[""].value,
            card: cards.signInCard(for: into.source))
    }
    /// The read ended with nothing to show; out of reach has its own notice above.
    private var unread: String? {
        let read = messaging.forwardReads[into.description]
        guard read.hasFailed, !reachability.isOutOfReach else { return nil }
        return if case .failed(let why) = read.phase { why } else { "Couldn’t read this chat." }
    }

    /// "Ben: see you then"; "Nothing here yet" for a chat with none, nil while read.
    private var lastLine: String? {
        guard let newest else { return nil }
        guard let last = newest.first else { return "Nothing here yet" }
        let words = last.text.isEmpty ? last.files.first.map { ChatPage.word(of: $0.kind) } ?? "" : last.text
        let who = last.fromMe ? GlanceCopy.you : last.sender?.name
        return who.map { "\($0): \(words)" } ?? words
    }

    private func readNewest() async {
        _ = await messaging.newestSecond(in: into)
    }

    private func readAgain() {
        Task { await readNewest() }
    }

    private func send() {
        guard let newest else { return }
        isSending = true
        refusal = nil
        Task {
            defer { isSending = false }
            let end = await messaging.forward(message, into: into, seen: newest)
            if let why = end.whyNotSent {
                refusal = why
                if !isUnsure { await readNewest() }
            } else {
                if isShown { close() }
            }
        }
    }
}
