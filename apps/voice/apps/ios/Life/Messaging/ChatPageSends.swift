import LifeConnector
import LifeUI
import SwiftUI

/// A chat page's foot (§10.5): his Sends standing in for their messages until the page shows them, and Life's open
/// draft for the chat, dashed. A Send held behind the one going is drawn at 60%; the one going turns solid bubble by
/// bubble as each goes (its `notifications/progress`, never a timer); one that did not go stays in place, Not sent with
/// its reason and Try again, or May have gone with its app. The draft draws every option of its card and "See card";
/// a tap on its bubbles opens them in the field to change.
struct ChatPageSends: View {
    let target: ChatPageTarget
    let chat: ChatPageChat
    @Environment(LifeStore.self) private var life
    @Environment(OutsideThreadDoor.self) private var door

    private var page: ChatPageStore { life.messaging.page(target) }
    private var sends: ChatSends { life.messaging.sends(target) }

    var body: some View {
        VStack(spacing: Metrics.Spacing.xs) {
            ForEach(sends.outgoing) { one in outgoing(one).transition(Motion.appears) }
            if let draft = page.read.value?.draft, life.asks.draftEdit(in: target)?.ref != draft.decision {
                agentDraft(draft).transition(Motion.appears)
            }
        }
        .padding(.top, Metrics.Spacing.s)
        .motion(Motion.rise, value: sends.outgoing)
        // A sent one's message landed: it stands in for it no more.
        .onChange(of: page.messages.compactMap(\.sentByCard), initial: true) { _, cards in
            sends.shown(byCards: Set(cards))
        }
    }

    // MARK: His Sends

    @ViewBuilder private func outgoing(_ one: ChatSends.Outgoing) -> some View {
        let words = one.card.words
        let look = ChatLook.of(one.card.draft.channel)
        switch one.phase {
        case .held:
            bubbles(words, look: look, one: one, pending: words.map { _ in true })
        case .going, .sent:
            let delivery =
                one.phase == .sent ? DraftDelivery.sent : DraftDelivery(life.state(of: .answer(ref: one.ref ?? "")))
            bubbles(words, look: look, one: one, pending: words.indices.map(delivery.isDrafted(bubble:)))
        case .ended(let failure):
            ended(one, words: words, look: look, failure: failure)
        }
    }

    /// Each bubble on his side: pending at 60% with a small clock, solid once it went; the last lands the flight.
    private func bubbles(_ words: [String], look: ChatLook, one: ChatSends.Outgoing, pending: [Bool]) -> some View {
        VStack(alignment: .trailing, spacing: Metrics.Spacing.xs / 2) {
            ForEach(words.indices, id: \.self) { i in
                let isPending = pending[i]
                HStack(spacing: Metrics.Spacing.xs) {
                    Spacer(minLength: 0)
                    if isPending { Glyph(.clock, size: 12).foregroundStyle(Palette.muted).accessibilityHidden(true) }
                    MessageBubble(tone: .sent, look: look, isLastOfRun: i == words.count - 1) { Text(words[i]) }
                        .font(.line)
                        .opacity(isPending ? 0.6 : 1)
                }
                .modifier(
                    Landing(isLast: i == words.count - 1, id: one.id, words: words[i], network: one.card.draft.channel)
                )
                .accessibilityLabel(isPending ? "Sending: \(words[i])" : "Sent: \(words[i])")
            }
        }
        .frame(maxWidth: .infinity, alignment: .trailing)
    }

    /// The last bubble of a Send is where its flight from the field lands.
    private struct Landing: ViewModifier {
        let isLast: Bool
        let id: UUID
        let words: String
        let network: String

        func body(content: Content) -> some View {
            if isLast { content.sendFlightLanding(id: id, words: words, files: [], network: network) } else { content }
        }
    }

    /// A Send that did not go: the bubbles that went solid, the first that did not with its reason and Try again (the
    /// rest of a run marked "Not sent"), or May have gone with no retry.
    @ViewBuilder private func ended(
        _ one: ChatSends.Outgoing, words: [String], look: ChatLook, failure: ActionFailure
    ) -> some View {
        let delivery = DraftDelivery(.failed(failure, steps: []))
        let went: Int = if case .partlySent(let sent, _) = delivery { sent } else { 0 }
        VStack(alignment: .trailing, spacing: Metrics.Spacing.xs / 2) {
            ForEach(words.indices, id: \.self) { i in
                if i < went {
                    MessageBubble(tone: .sent, look: look) { Text(words[i]) }.font(.line)
                        .frame(maxWidth: .infinity, alignment: .trailing)
                } else if delivery == .mayHaveGone {
                    NotSentBubble(
                        text: words[i],
                        outcome: i == words.count - 1
                            ? .mayHaveGone(
                                app: chat.open?.appName ?? Channel.name(one.card.draft.channel), open: chat.open?.url)
                            : .restOfRun,
                        look: look)
                } else {
                    NotSentBubble(
                        text: words[i], outcome: i == went ? .notSent(line: failure.reason) : .restOfRun, look: look,
                        canRetry: failure.canTryAgain
                            && life.messaging.canSend(in: target, through: one.card.draft.channel)
                    ) { Task { await sends.tryAgain(one.id) } }
                }
            }
        }
    }

    // MARK: Life's draft

    /// The open agent card for this chat, dashed in the draft look: a tap on it opens its bubbles in the field to change;
    /// every option of the card under it, then "See card". Shimmering while Life redrafts after the thread moved.
    private func agentDraft(_ draft: LifeConnector.ChatPage.Draft) -> some View {
        let decision = life.asks.ask(draft.decision)?.decision
        let look = ChatLook.of(target.chatRef?.source ?? chat.sendVia?.first?.source)
        let isRedrafting = sends.redrafting == draft.decision
        // Sent as drafted: each bubble turns solid as it goes, on Life's progress.
        let answer = life.state(of: .answer(ref: draft.decision))
        let delivery = DraftDelivery(answer)
        // Answered on this phone: its words and its options go at once (no second Send), before the page reads it again.
        let isAnswered = if case .succeeded = answer { true } else { false }
        let canAnswer =
            !isRedrafting
            && (target.chatRef ?? chat.sendVia?.first).map {
                life.messaging.canSend(in: target, through: $0.source)
            } == true
        return VStack(alignment: .trailing, spacing: Metrics.Spacing.s) {
            if !isAnswered {
                Text(isRedrafting ? "Life is redrafting…" : "Life drafted this").font(.meta)
                    .foregroundStyle(Palette.muted)
            }
            Button {
                guard let decision, decision.canHandEdit else { return }
                life.asks.beginDraftEdit(
                    .init(
                        ref: draft.decision, title: AskLook(decision: decision).title(fallback: chat.name),
                        matter: decision.conversationMatter, kind: .byHand(original: draft.bubbles)),
                    in: target)
            } label: {
                VStack(alignment: .trailing, spacing: Metrics.Spacing.xs / 2) {
                    ForEach(draft.bubbles.indices, id: \.self) { i in
                        let isDrafted = delivery.isDrafted(bubble: i)
                        MessageBubble(
                            tone: isDrafted ? .washed : .sent, look: look, isLastOfRun: i == draft.bubbles.count - 1,
                            isDashed: isDrafted
                        ) {
                            VStack(alignment: .leading, spacing: Metrics.Spacing.xs / 2) {
                                if isRedrafting {
                                    ShimmerText(text: Text(draft.bubbles[i]))
                                } else {
                                    Text(draft.bubbles[i])
                                }
                                if let his = draft.translations, his.indices.contains(i) {
                                    Text(his[i]).font(.meta).foregroundStyle(Palette.muted)
                                }
                            }
                        }
                        .font(.line)
                    }
                }
            }
            .buttonStyle(.plain)
            .disabled(isRedrafting || isAnswered)
            .accessibilityHint(isAnswered ? "" : "Change it before it goes")
            if isAnswered {
                if delivery == .sent { SentMark().transition(.opacity) }
            } else {
                if let notSent = draft.notSent { Text("Not sent: \(notSent)").font(.meta).foregroundStyle(Palette.flag) }
                options(of: draft, decision: decision, canAnswer: canAnswer).transition(.opacity)
            }
        }
        .frame(maxWidth: .infinity, alignment: .trailing)
        .motion(Motion.standard, value: isRedrafting)
        .motion(Motion.standard, value: isAnswered)
    }

    /// Every option of its card, the one that sends filled, then "See card".
    private func options(
        of draft: LifeConnector.ChatPage.Draft, decision: Decision?, canAnswer: Bool
    ) -> some View {
        EditChips(edits: []) {
            ForEach(decision?.options ?? [], id: \.id) { option in
                QuietChip(option.label, isMuted: option.outgoing != true, isPrimary: option.outgoing == true) {
                    Task {
                        _ = await sends.answerDraft(
                            .card(AnswerRequest(ref: draft.decision, options: [option.id])), ref: draft.decision)
                    }
                }
                .fixedSize()
                .disabled(!canAnswer || life.state(of: .answer(ref: draft.decision)).isRunning)
            }
            QuietChip("See card", isMuted: true) {
                door.open(.ask(.ref(draft.decision, origin: nil, client: nil)))
            }
            .fixedSize()
        }
    }
}

/// "✓ Sent" under a draft that went from here, in Life's calm `ok`, fading after a moment (Sending… → ✓ Sent → settled).
private struct SentMark: View {
    @State private var isShown = true

    var body: some View {
        HStack(spacing: Metrics.Spacing.xs) {
            Glyph(.tick, size: Metrics.Chat.badge * 0.75)
            Text("Sent")
        }
        .font(.meta).foregroundStyle(Palette.ok)
        .opacity(isShown ? 1 : 0)
        .accessibilityElement(children: .combine)
        .task {
            try? await Task.sleep(for: .seconds(2))
            Motion.animate(Motion.standard) { isShown = false }
        }
    }
}
