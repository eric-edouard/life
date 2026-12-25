import LifeUI
import LifeWire
import ServerAPI
import SwiftUI

/// A cited recording's Play, above what Life says of it (an answer's `life:` link, unfolded or opened): a turn plays as
/// a read-along of its words (`ReadAlong`), a recorded conversation whole (`ConversationPlayer`). Both are read from the
/// paired voice server (`GET /turns/clip`, `GET /conversations/{id}`); while that is unpaired, unreachable or holds no
/// audio for it, `fallback` renders instead.
internal struct RecordingPlayer<Fallback: View>: View {
    private enum Loaded: Equatable {
        case loading, nothing
        case turn(ReadAlongSource)
        case conversation(UUID, [RecordingSpan])
    }

    internal let recording: RecordingRef
    private let fallback: () -> Fallback

    @Environment(SyncStore.self) private var sync
    @State private var loaded = Loaded.loading

    internal init(recording: RecordingRef, @ViewBuilder fallback: @escaping () -> Fallback = { EmptyView() }) {
        self.recording = recording
        self.fallback = fallback
    }

    internal var body: some View {
        // A stack, never a bare `Group`: its task runs while nothing has loaded yet (an empty view runs none).
        VStack(alignment: .leading, spacing: Metrics.Spacing.zero) {
            switch loaded {
            case .loading: EmptyView()
            case .nothing: fallback()
            case .turn(let source): ReadAlong(source: source).padding(.bottom, Metrics.Spacing.m)
            case let .conversation(id, spans):
                ConversationPlayer(conversation: id, spans: spans).padding(.bottom, Metrics.Spacing.m)
            }
        }
        .task(id: recording) { loaded = await Self.load(recording, from: sync.client) }
    }

    private static func load(_ recording: RecordingRef, from client: ServerClient?) async -> Loaded {
        switch recording {
        case let .turn(job, index):
            guard let clip = try? await client?.turnClip(job: job, turn: index), let span = clip.span else {
                return .nothing
            }
            let words = clip.words.isEmpty ? nil : clip.words
            return .turn(.init(audio: .clip(span.job, from: span.start, to: span.end), text: clip.text, words: words))
        case .conversation(let id):
            guard let spans = try? await client?.recordedConversation(id).spans, !spans.isEmpty else { return .nothing }
            return .conversation(id, spans)
        }
    }
}
