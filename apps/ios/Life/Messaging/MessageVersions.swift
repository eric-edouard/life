import LifeWire
import LifeUI
import SwiftUI

/// An edited message's versions (`.messageVersions`, a small sheet from its "Edited"): every text it had, oldest first,
/// each with when Life saw it, the last marked as it reads now. Read once each time it opens (`read_message_versions`).
struct MessageVersionsSheet: View {
    let message: MessageRef
    @Environment(LifeStore.self) private var life
    @Environment(\.dismiss) private var dismiss
    private var answer: Result<MessageVersions, MCPError>? {
        let read = life.messaging.versionReads[message.description]
        if let value = read.value { return .success(value) }
        switch read.phase {
        case .unreachable: return .failure(.unreachable)
        case .notPaired: return .failure(.notPaired)
        case .failed(let reason): return .failure(.failed(reason))
        default: return nil
        }
    }

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: Metrics.Spacing.l) {
                MessagingOutOfReach()
                content
            }
            .padding(.horizontal, Metrics.gutter).padding(.vertical, Metrics.Spacing.m)
        }
        .navigationTitle(GlanceCopy.edited)
        .navigationBarTitleDisplayMode(.inline)
        .toolbar { CloseItem { dismiss() } }
        .sheetStack()
        // Again when Life comes back in reach, so a read refused out of reach never stays on its error.
        .task(id: life.isOutOfReach) { if (try? answer?.get()) == nil { await read() } }
    }

    /// What went wrong, in his words: a Mac whose Life has no versions to give (an older Life: no such tool, or an
    /// answer this app can't read) is not a failed read, and never sends him to update the phone.
    static func words(of error: MCPError) -> (title: String, message: String) {
        let why: String? =
            switch error {
            case .refused(let why), .failed(let why): why
            default: nil
            }
        if let why, why == MCPError.unreadable.reason || why.contains("not found") {
            return ("Your computer can’t show past versions yet", "Update Life on your computer to see them")
        }
        return ("Couldn’t show past versions", error.reason)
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
            let (title, message) = Self.words(of: error)
            VStack(spacing: Metrics.Spacing.s) {
                ChatListEmpty(title: title, message: message, mark: .alert)
                // Out of reach the mark above says it; the read goes again when Life answers.
                if !life.isOutOfReach {
                    Button(PhoneCopy.tryAgain) { Task { await read() } }
                        .buttonStyle(.pill(.quiet, size: .compact)).fixedSize()
                }
            }
            .frame(maxWidth: .infinity)
        case nil:
            Spinner().frame(maxWidth: .infinity).padding(.vertical, Metrics.Spacing.xl)
        }
    }

    private func read() async {
        _ = await life.messaging.versions(of: message)
    }
}
