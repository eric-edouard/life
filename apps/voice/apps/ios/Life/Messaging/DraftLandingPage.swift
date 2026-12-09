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
/// or the card itself; out of reach, the notice, read again once reach returns; gone or ended, the line why
/// (`DraftLanding`). A card that is not a chat draft, or that can't be read here, opens as every notified card does,
/// whose page says why itself.
struct DraftLandingPage: View {
    let presentation: DraftLandingPresentation
    @Environment(LifeStore.self) private var life
    @Environment(OutsideThreadDoor.self) private var door
    @State private var landing: DraftLanding<NotifiedDraft>?

    var body: some View {
        Group {
            switch landing?.state ?? .resolving {
            case .resolving, .landed: PageLoadingSkeleton(kind: .chatList)
            case .outOfReach(let why): line(why)
            case .gone: line(DraftReadyNotification.handled)
            case .ended(let why): line(why)
            }
        }
        .task {
            guard landing == nil else { return }
            landing = DraftLanding(read: read, whyOutOfReach: { [life] in life.whyOutOfReach })
        }
        .onChange(of: life.isOutOfReach) { landing?.noteReach() }
        .onChange(of: settled) { _, settled in settled.map(land) }
    }

    /// What the landing ended on, when the page goes on elsewhere: the chat page or the card.
    private var settled: NotifiedDraft? {
        switch landing?.state {
        case .landed(let to)?: to
        case .gone?, .ended?, .outOfReach?: presentation.kind == .card ? .card : nil
        default: nil
        }
    }

    private func line(_ words: String) -> some View {
        Text(words).font(.line).foregroundStyle(Palette.muted)
            .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .top)
            .padding(Metrics.Spacing.l)
    }

    private func read() async throws -> NotifiedDraft? {
        let (pushId, origin, client) = (presentation.pushId, presentation.life, presentation.client)
        switch presentation.kind {
        case .card:
            return await life.notifiedCard(pushId: pushId, kept: nil, life: origin, client: client).map {
                NotifiedDraft.of($0.decision)
            }
        case .suggestion(let kept):
            // Another pairing's notification reads nothing: gone.
            guard let paired = life.pairedLife,
                DecisionNotification.isOf(
                    life: origin, client: client, pairedWith: paired.origin, clientID: paired.clientID)
            else { return nil }
            let text = try await life.api.readQuickSuggestions(pushId: pushId, at: paired.origin, clientID: paired.clientID)
            let kept = kept.flatMap { try? JSONDecoder().decode(DraftReadyNotification.Kept.self, from: Data($0.utf8)) }
            return QuickSuggestions.parsed(text).flatMap { NotifiedDraft.of($0, kept: kept) }
        }
    }

    private func land(_ to: NotifiedDraft) {
        switch to {
        case .chat(let target, let name, let composer):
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
