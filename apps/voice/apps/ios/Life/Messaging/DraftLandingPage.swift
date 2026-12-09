import LifeConnector
import LifeUI
import SwiftUI

/// A draft-ready notification's tap (spec §9.1): which one, by its push. Neither kind keeps its chat on disk, so the page
/// reads it in memory before it lands.
struct DraftLandingPresentation: Hashable {
    enum Kind: Hashable {
        /// A quick suggestion: its kept ids (JSON, `DraftReadyNotification.keptKey`).
        case suggestion(kept: String?)
        /// A card with no kept card: a chat-draft card, or one whose service read timed out.
        case card
    }
    let pushId: String
    let kind: Kind
    let life: String?
    let client: String?
}

/// While a draft-ready tap resolves: the resolving skeleton, then the chat page (a suggestion's bubbles in its composer)
/// or the card itself; out of reach, Messaging's out-of-reach notice over the skeleton, read again once reach returns;
/// gone or ended, Messaging's list with the line why (`DraftLanding`, `DraftLandingNotice`). A card that is not a chat
/// draft, or that can't be read here, opens as every notified card does, whose page says why itself.
struct DraftLandingPage: View {
    let presentation: DraftLandingPresentation
    @Environment(LifeStore.self) private var life
    @Environment(OutsideThreadDoor.self) private var door
    @State private var landing: DraftLanding<NotifiedDraft>?

    var body: some View {
        Group {
            if case .outOfReach(let why)? = landing?.state {
                VStack(spacing: 0) {
                    // The seam's notice, or the read's own words when only the read found Life out of reach.
                    if life.isOutOfReach { MessagingOutOfReach() } else { NoticeBlock(title: why, mark: .mac) }
                    PageLoadingSkeleton(kind: .chatList)
                }
                .padding(.top, Metrics.Spacing.s)
            } else {
                PageLoadingSkeleton(kind: .chatList)
            }
        }
        .task {
            guard landing == nil else { return }
            door.draftLandingLine = nil
            landing = DraftLanding(read: read, whyOutOfReach: { [life] in life.whyOutOfReach })
        }
        .onChange(of: life.isOutOfReach) { landing?.noteReach() }
        .onChange(of: settled) { _, settled in
            switch settled {
            case .to(let to)?: land(to)
            case .list(let line)?: toList(line: line)
            case nil: break
            }
        }
    }

    /// What the landing ended on, when the page goes on elsewhere: the chat page, the card (a card the read couldn't
    /// give opens as every notified card does), or Messaging's list with the line why. Out of reach, a suggestion's
    /// skeleton waits with the notice for reach.
    private var settled: Settled? {
        switch (presentation.kind, landing?.state) {
        case (_, .landed(let to)?): .to(to)
        case (.card, .gone?), (.card, .ended?), (.card, .outOfReach?): .to(.card)
        case (_, .gone?): .list(line: DraftReadyNotification.handled)
        case (_, .ended(let why)?): .list(line: why)
        default: nil
        }
    }

    private enum Settled: Equatable {
        case to(NotifiedDraft)
        case list(line: String)
    }

    private func read() async throws -> NotifiedDraft? {
        let (pushId, origin, client) = (presentation.pushId, presentation.life, presentation.client)
        switch presentation.kind {
        case .card:
            return await life.notifiedCard(pushId: pushId, kept: nil, life: origin, client: client).map {
                NotifiedDraft.of($0.decision)
            }
        case .suggestion(let kept):
            // Another pairing's notification reads nothing: Messaging's list.
            guard let paired = life.pairedLife,
                DecisionNotification.isOf(
                    life: origin, client: client, pairedWith: paired.origin, clientID: paired.clientID)
            else { return .list }
            let text = try await life.api.readQuickSuggestions(pushId: pushId, at: paired.origin, clientID: paired.clientID)
            let kept = kept.flatMap { try? JSONDecoder().decode(DraftReadyNotification.Kept.self, from: Data($0.utf8)) }
            return QuickSuggestions.parsed(text).flatMap { NotifiedDraft.of($0, kept: kept) }
        }
    }

    private func toList(line: String?) {
        door.draftLandingLine = line.map { DraftLandingLine(words: $0, chat: nil) }
        door.closeAll(in: .messaging, animated: false)
    }

    private func land(_ to: NotifiedDraft) {
        switch to {
        case .list: toList(line: nil)
        case .chat(let target, let name, let composer, let notice):
            door.draftLandingLine = notice.map { DraftLandingLine(words: $0, chat: target) }
            if let composer {
                // ponytail: no `fromSuggestion` on the slot until lane 1's composer adds it; his Send there asks the
                // card without it.
                var slot = life.composers[target]
                slot.bubbles = composer.suggestion.bubbles.indices.map { i in
                    let translation = composer.suggestion.translations.flatMap { i < $0.count ? $0[i] : nil }
                    return translation.map {
                        ComposerStore<AskAttachment>.BubbleRow(
                            words: $0, translated: composer.suggestion.bubbles[i], translatedFrom: $0)
                    } ?? .init(words: composer.suggestion.bubbles[i])
                }
                slot.seenUpTo = composer.seenUpTo
                life.composers[target] = slot
            }
            door.replace(with: .chatPage(ChatPagePresentation(target: target, name: name)))
        case .card:
            door.replace(
                with: .ask(
                    .notification(
                        pushId: presentation.pushId, kept: nil, origin: presentation.life, client: presentation.client)))
        }
    }
}

/// A draft-ready tap's ending words and the Messaging screen they show on: a chat page (its chat), or the list (nil).
struct DraftLandingLine: Equatable {
    let words: String
    let chat: ChatPageTarget?
}

/// A draft-ready tap's ending words atop the Messaging screen it ended on (spec §9.1): "That draft was already
/// handled", or "Couldn't open that draft: <reason>". Leaving that screen clears them.
struct DraftLandingNotice: View {
    /// The chat page showing it; nil on Messaging's list.
    let chat: ChatPageTarget?
    @Environment(OutsideThreadDoor.self) private var door

    var body: some View {
        if let line = door.draftLandingLine, line.chat == chat {
            NoticeBlock(title: line.words, mark: .alert)
                .padding(.vertical, Metrics.Spacing.s)
                .transition(Motion.appears)
                .onDisappear { if door.draftLandingLine == line { door.draftLandingLine = nil } }
        }
    }
}
