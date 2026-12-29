import LifeThreadState
import LifeTransport
import LifeUI
import LifeWire
import SwiftUI

/// Words he told Life to remember, whole, opened from the reply that saved them, with Remove when that reply names the
/// line it saved.
struct SavedWordsSheet: View {
    let words: String
    let close: () -> Void
    @Environment(LifeReachability.self) private var reachability
    @Environment(OutsideThreadDoor.self) private var door
    /// Nil: a reply from before saves named their line, read only.
    @State private var removal: SavedLineRemoval?
    @State private var isShown = true
    private let removed: () -> Void

    init(words: String, ref: String?, api: any LifeAPI, removed: @escaping () -> Void = {}, close: @escaping () -> Void)
    {
        (self.words, self.removed, self.close) = (words, removed, close)
        _removal = State(
            initialValue: ref.map { ref in
                SavedLineRemoval { try await api.removeSavedLine(ref, said: "Remove", confirm: $0) }
            })
    }

    var body: some View {
        VStack(alignment: .leading, spacing: Metrics.Spacing.l) {
            if removal?.phase == .alreadyRemoved {
                Text(MCPError.alreadyRemoved.reason).font(.rowTitle).foregroundStyle(Palette.fg)
            } else if let removal, removal.todosLeft > 0 {
                Text(SavedLineAnswer.leftWords(removal.todosLeft)).font(.rowTitle).foregroundStyle(Palette.fg)
                    .fixedSize(horizontal: false, vertical: true)
            }
            VStack(alignment: .leading, spacing: Metrics.Spacing.s) {
                Text("In your words").font(.line).foregroundStyle(Palette.muted)
                Text(verbatim: words).font(.titleLight).foregroundStyle(Palette.fg)
                    .fixedSize(horizontal: false, vertical: true).textSelection(.enabled)
            }
            SettingsFailure(text: removal?.failure)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .sheetScroll {
            SheetHeader(title: "Saved to memory", close: close)
        } buttons: {
            if let removal, removal.phase != .alreadyRemoved, removal.todosLeft == 0 {
                Button("Remove") { ask(removal) }.buttonStyle(.pill(.quiet, isBusy: removal.isBusy))
                    .accessibilityIdentifier(AID.wordsRemove)
                    .disabled(removal.isBusy || reachability.isOutOfReach)
            }
        }
        .fittedSheet()
        .interactiveDismissDisabled(removal?.phase == .removing)
        .task {
            await removal?.read()
            if ProcessInfo.processInfo.arguments.contains("-e2eShoot"), let removal {
                try? await Task.sleep(for: .seconds(1))
                ask(removal)
            }
        }
        .onDisappear { isShown = false }
    }

    private func ask(_ removal: SavedLineRemoval) {
        Task {
            await removal.read()
            guard isShown, removal.phase == .open, let preview = removal.preview else { return }
            door.open(
                .confirm(
                    .init(
                        title: SavedLinePreview.title, message: preview.message, action: "Remove", isDestructive: true
                    ) { remove(preview, by: removal) }), zoom: .system)
        }
    }

    private func remove(_ shown: SavedLinePreview, by removal: SavedLineRemoval) {
        Task {
            let hasChanged = await removal.remove(shown)
            if removal.phase == .removed { removed() }
            guard isShown else { return }
            if removal.phase == .removed {
                // To-dos that may still be on his list: the sheet stays to say so.
                if removal.todosLeft == 0 { close() }
            } else if hasChanged {
                ask(removal)
            }
        }
    }
}
