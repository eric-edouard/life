import LifeConnector
import LifeUI
import SwiftUI

/// An edited message's versions (`.messageVersions`, a small sheet from its "Edited"): every text it had, oldest first,
/// each with when Life saw it, the last marked as it reads now. Read once each time it opens (`read_message_versions`).
struct MessageVersionsSheet: View {
    let message: MessageRef
    @Environment(LifeStore.self) private var life
    @State private var answer: Result<MessageVersions, MCPError>?

    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(alignment: .leading, spacing: Metrics.Spacing.l) {
                    if life.isOutOfReach {
                        let notice = OutOfReachNotice.of(isOffline: life.isOffline)
                        NoticeBlock(
                            title: notice.title(since: life.outOfReachSince), message: notice.messagingWords,
                            mark: notice.mark)
                    }
                    content
                }
                .padding(.horizontal, Metrics.gutter).padding(.vertical, Metrics.Spacing.m)
            }
            .navigationTitle("Edited")
            .navigationBarTitleDisplayMode(.inline)
        }
        .task { await read() }
    }

    @ViewBuilder private var content: some View {
        switch answer {
        case .success(let versions):
            ForEach(Array(versions.versions.enumerated()), id: \.offset) { i, version in
                let isNow = i == versions.versions.count - 1
                VStack(alignment: .leading, spacing: Metrics.Spacing.xs) {
                    Text(isNow ? "Now" : "Version \(i + 1)").font(.metaStrong)
                        .foregroundStyle(isNow ? Palette.fg : Palette.muted)
                    Text(version.text).font(.body15).foregroundStyle(isNow ? Palette.fg : Palette.muted)
                        .textSelection(.enabled)
                    Text(version.at.formatted(date: .abbreviated, time: .shortened)).font(.meta)
                        .foregroundStyle(Palette.muted)
                }
                .frame(maxWidth: .infinity, alignment: .leading)
                .accessibilityElement(children: .combine)
            }
        case .failure(let error):
            PageLoadNotice.failed(error.reason, isDisabled: life.isOutOfReach) { Task { await read() } }
        case nil:
            Spinner().frame(maxWidth: .infinity).padding(.vertical, Metrics.Spacing.xl)
        }
    }

    private func read() async {
        answer = nil
        if let read = await life.messaging.versions(of: message) { answer = read }
    }
}
