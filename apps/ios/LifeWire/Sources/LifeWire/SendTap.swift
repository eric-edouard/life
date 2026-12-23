/// His one tap that sends or acts outside Life from the app (`send tap`, answered through `LifeStore.answerTapped`):
/// the rule of whether an answer may wait in the queue while Life is out of reach (SHARED-RULES §5).
public enum SendTap {
    /// Whether tapping `option` on `requestForOwner` sends, signs in, or acts outside Life on his computer:
    /// disabled with a plain one-line reason while out of reach, and never queued (SHARED-RULES §5).
    public static func isOutwardAction(_ option: RequestForOwner.Option, on requestForOwner: RequestForOwner) -> Bool {
        option.outgoing == true
            || option.signsIn == true
            || option.verifiesOwner == true
            || option.showsComputer == true
            || option.adds == true
            || option.role == .runCheck
            || option.role == .showOnComputer
            || (requestForOwner.doneSeenBy == .access && option.looks == true)
    }

    /// Plain one-line reason shown beneath an outward action when his computer is out of reach; nil for answers about
    /// himself that queue instead (SHARED-RULES §5 & §12).
    public static func outOfReachReason(for option: RequestForOwner.Option, on requestForOwner: RequestForOwner)
        -> String?
    {
        if option.outgoing == true { return "Sending needs your computer." }
        if option.signsIn == true { return "Signing in needs your computer." }
        if option.showsComputer == true { return "Seeing it needs your computer." }
        if option.unlocksHost == true { return "Unlocking needs your computer." }
        if option.verifiesOwner == true { return "Confirming needs your computer." }
        if option.adds == true { return "Adding to Calendar needs your computer." }
        if option.role == .runCheck { return "Checking this needs your computer." }
        if option.role == .showOnComputer { return "Needs your computer to answer." }
        if requestForOwner.doneSeenBy == .access && option.looks == true { return "Checking this needs your computer." }
        return nil
    }

    /// Whether a card-level draft edit may be queued: never for a chat's draft, so a chat's edit is never sent later,
    /// unseen (D18).
    public static func delivery(on requestForOwner: RequestForOwner?) -> DeliveryMode {
        requestForOwner?.draft.map { !$0.isMail } == true ? .sendNow : .queueIfOutOfReach
    }

    /// Whether `request` on `requestForOwner` may queue while out of reach: never for any outward action (sending a
    /// chat or mail draft, signing in, adding to Calendar, checking his computer) and never
    /// for a chat draft edit; his word about himself (Done, Not yet, Later, Drop, naming) queues (SHARED-RULES §5).
    public static func delivery(for request: AnswerRequest, on requestForOwner: RequestForOwner?) -> DeliveryMode {
        if let requestForOwner {
            if request.edit != nil, requestForOwner.draft.map({ !$0.isMail }) == true {
                return .sendNow
            }
            let hasOutward = request.options.contains { id in
                requestForOwner.options.first { $0.id == id }.map { isOutwardAction($0, on: requestForOwner) } == true
            }
            if hasOutward { return .sendNow }
        }
        return .queueIfOutOfReach
    }
}
