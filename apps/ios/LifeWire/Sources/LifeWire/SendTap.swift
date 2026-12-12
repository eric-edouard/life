/// His one tap that sends or acts in a chat from the app (`send tap`, answered through `LifeStore.answerTapped`): the
/// rule of whether its answer may wait in the queue while Life is out of reach. Not the answer that follows.
public enum SendTap {
    /// Whether an answer to `decision` may be queued: never for a chat's draft (a mail's may), so a chat's message is
    /// never kept to send later, unseen (D18).
    public static func delivery(on decision: RequestForOwner?) -> DeliveryMode {
        decision?.draft.map { !$0.isMail } == true ? .sendNow : .queueIfOutOfReach
    }
}
