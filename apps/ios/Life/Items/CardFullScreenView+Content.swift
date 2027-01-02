import LifeMessaging
import LifeNavigation
import LifeReadState
import LifeThreadState
import LifeWire
import LifeUI
import SwiftUI
import UIKit

extension CardFullScreenView {
    @ViewBuilder func askActionsContent(_ ask: RequestThreadItem, state: CardFullScreenState) -> some View {
        let bindable = Bindable(state)
        let ownerRequest = ask.requestForOwner
        let card = ownerRequest ?? ask.asked ?? state.keptRequest
        let action = life.cardActionState(for: ask.ref, version: ask.requestForOwner?.cardVersion)
        let isQueued = cards.isQueued(ask.ref)
        let isAnswered = state.tapped != nil && state.tapped != AnswerPills.later && !ask.isAnswerable

        VStack(alignment: .leading, spacing: Metrics.Spacing.l) {
            if let own = ask.ownMessage {
                // His own message took the draft's place: his words as they went, or the way to them.
                if let card, let words = own.words {
                    DraftCard(
                        requestForOwner: card.withOwnMessage(words), context: .card, isAnswerable: false,
                        isSent: own.isSent, isHisOwn: true)
                } else if let card, let target = card.chatPage {
                    let source = zoomID(state.zoomScope, "ownMessageChat")
                    Button(PhoneCopy.seeFullChat) {
                        door?.open(
                            .messaging(.chatPage(ChatPagePresentation(target: target, name: card.head?.name))),
                            zoom: .from(source))
                    }
                    .buttonStyle(.pill(.quiet))
                    .pageZoomSource(source)
                }
            } else if let card, card.draft != nil {
                // The draft and its answers, the same card the chat and matter pages draw (`DraftCard`).
                DraftCard(
                    requestForOwner: card, context: .card,
                    isAnswerable: (ask.isAnswerable || isAnswered) && !isQueued,
                    isSent: ask.closed?.sent != nil,
                    isBusyFromRelaunch: ask.state == .underWay && !action.isRunning && state.tapped == nil,
                    failedReviewFileIDs: state.failedReviewFileIDs
                ) { picked in
                    // Discarded, nothing is left here: on he goes, its Undo in the toast.
                    let isDiscard: Bool = card.options.first { $0.id == picked }?.isDiscard == true
                    if isDiscard { goOn(state: state) } else { state.tapped = picked }
                }
                .isWaitingDraftTarget(hasWaitingOutgoingDraft(for: ask, state: state))
            }

            // Primary Ask actions sit inline right beneath the draft / card, above the persistent AskField;
            // while he names who it is, the people to pick stand in their place.
            if cards.naming == ask.ref, let ownerRequest = card {
                naming(ownerRequest, state: state)
            } else {
                // Keyed by the card: going through people, the next one starts fresh (no Later menu left open).
                AskActionsSection(
                    ask: ask, requestForOwner: card, action: action, tapped: state.tapped,
                    isRedoing: card?.change(sent: cards.sentChange(ask.ref))?.state == .redoing,
                    isEditingThisDraft: isEditingThisDraft, drawsAnswers: card?.draft == nil,
                    failedReviewFileIDs: state.failedReviewFileIDs,
                    activeHandoff: activeHandoff(for: ask, card: card),
                    isRequestingHandoff: isRequestingHandoff(for: ask, card: card),
                    handoffDetailLine: handoffDetailLine(for: ask, card: card),
                    isConfirmingUndo: bindable.isConfirmingUndo,
                    inProgress: bindable.inProgress,
                    answer: { id in answer(id, ask: ask, state: state) },
                    answerPicks: { ids in answerPicks(ids, ask: ask, state: state) },
                    later: { later(ask, state: state) },
                    skip: { goOn(state: state) },
                    cancelQueued: { cancelQueued(ask, state: state) }
                ) { undoTapped(ask) }
                .id(ask.ref)
                #if DEBUG
                    .modifier(E2E.Rebuilt())
                #endif
            }

            if hasRating(ask, state: state) {
                RatingRow(
                    picked: state.rated,
                    pick: { reaction in
                        let target = life.pairedLife
                        Task {
                            await life.answerTapped(
                                .rating(ask.ref, RatingMark.of(reaction)), on: ask.requestForOwner ?? state.keptRequest,
                                for: target)
                            if case .succeeded = life.state(of: .answer(ref: ask.ref)) {
                                state.rated = reaction
                            } else if cards.isQueued(ask.ref) {
                                state.rated = reaction
                            }
                        }
                    },
                    close: { state.isRatingClosed = true },
                    identify: { AID.askRate(ask.ref, RatingMark.of($0).rawValue) }
                )
                .appears()
            }
        }
        .motion(Motion.standard, value: ask.state)
        .motion(Motion.standard, value: action.isRunning)
    }

    /// Bound review files (images and PDFs, leading with changed items) when attached, else legacy context pictures.
    @ViewBuilder func requestContextGallery(for card: RequestForOwner, state: CardFullScreenState) -> some View {
        let bindable = Bindable(state)
        let allReview = RequestMediaGallery.reviewFiles(card: card.ref, files: card.reviewFiles)
        if !allReview.isEmpty {
            RequestReviewFilesView(
                card: card,
                allReview: allReview,
                mediaZoomScope: state.mediaZoomScope,
                failedReviewFileIDs: bindable.failedReviewFileIDs,
                reviewReloadAttempt: bindable.reviewReloadAttempt
            )
        } else {
            let gallery = RequestMediaGallery.contextPictures(card: card.ref, lifeLinks: card.lifeLinks)
            if !gallery.isEmpty {
                RequestMediaGalleryView(
                    gallery: gallery,
                    thumbnails: life.draftThumbnails,
                    reloadToken: life.isOutOfReach ? "offline" : "online",
                    namespace: draftFileOpening?.namespace,
                    zoomPrefix: "\(state.mediaZoomScope)/\(card.ref)",
                    onOpen: { items, initialIndex, zoomID in
                        let fileItems = items.compactMap { item -> FileItem? in
                            guard case .requestFile(let requestCard, let id) = item.source else { return nil }
                            let file = ThreadFile(id: id, name: item.name, type: "image/*")
                            return FileItem(
                                name: item.name,
                                source: .requestFile(card: requestCard, file: file),
                                preview: nil
                            )
                        }
                        guard !fileItems.isEmpty else { return }
                        door?.open(
                            .file(FilePresentation(items: fileItems, initialIndex: initialIndex)),
                            zoom: .from(zoomID))
                    }
                )
            }
        }
    }

    /// Lead question and supporting context for non-draft asks (never duplicates `AskLook`'s person-picker prompt).
    @ViewBuilder func nonDraftLead(requestForOwner: RequestForOwner, title: String) -> some View {
        if let lead = requestForOwner.leadQuestion(beside: title, drawsPeople: true) {
            MarkdownView(text: lead, isAnswer: true)
        }

        if let contextText = requestForOwner.leadContext(beside: title) {
            MarkdownView(text: contextText, isAnswer: true)
        }
    }

    /// The card's own body (its plan, needs, clips, people to pick).
    @ViewBuilder func askCardBody(
        requestForOwner: RequestForOwner, look: AskLook, state: CardFullScreenState
    ) -> some View {
        look.body { party in
            guard let request = requestForOwner.answer(naming: .person(party.ref)) else { return }
            tap(request, on: requestForOwner, state: state)
        }
    }

}
