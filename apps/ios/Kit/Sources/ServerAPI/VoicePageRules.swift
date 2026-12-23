import Observation

/// The one play a page asked for. Its audio may still be on its way when he moves on: cancelled, it never starts, and
/// only the newest play says when the wait is over.
@preconcurrency
@MainActor @Observable public final class ClipPlay {
    /// Its audio isn't here yet.
    public private(set) var isLoading = false
    @ObservationIgnored private var id: String?
    @ObservationIgnored private var task: Task<Void, Never>?

    public init() { /* nothing asked for yet */  }

    /// `play` gets the audio and starts it unless its task was cancelled meanwhile; false when it couldn't.
    @preconcurrency
    public func start(
        _ id: String, play: @escaping @MainActor () async -> Bool,
        failed: @escaping @MainActor () -> Void = { /* quiet */  }
    ) {
        cancel()
        (self.id, isLoading) = (id, true)
        task = Task {
            let isStarted = await play()
            guard !Task.isCancelled else { return }
            isLoading = false
            if !isStarted { failed() }
        }
    }

    /// Ends the wait; the id of what may be playing by now, for the player to stop.
    @discardableResult public func cancel() -> String? {
        task?.cancel()
        (task, isLoading) = (nil, false)
        defer { id = nil }
        return id
    }
}

/// Where his voice stands, from reads that can land out of order: the newest asked wins, and a read that failed changes
/// nothing.
public struct VoiceStanding: Sendable, Equatable {
    public private(set) var status: OwnerVoiceStatus?
    private var asked = 0
    private var landed = 0

    public init() { /* his computer hasn't said */  }

    /// Before a read goes out; for a save, once its reply is here, so no read that began earlier undoes it.
    public mutating func ask() -> Int {
        asked += 1
        return asked
    }

    public mutating func take(_ reply: OwnerVoiceStatus?, asked ticket: Int) {
        guard let reply, ticket > landed else { return }
        // Busy, or its speech service didn't answer: what he was told still stands. A computer that can't learn from a
        // recording did answer.
        if reply.isConfirmed == nil, reply.canRecord, status?.isConfirmed != nil { return }
        (status, landed) = (reply, ticket)
    }
}
