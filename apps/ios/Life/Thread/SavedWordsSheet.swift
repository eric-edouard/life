import LifeNavigation
import LifeUI
import LifeWire
import SwiftUI

/// Words he told Life to remember, opened from the reply that saved them.
struct SavedWords {
    let words: String
    /// Their line in his memory; nil on a reply from before rows named it: read, not removed.
    let ref: String?
}

/// The saved words whole, and their Remove. No Save: a line is never rewritten, and removing the old one takes the
/// messages that say it, this chat's included.
struct SavedWordsSheet: View {
    let saved: SavedWords
    let close: () -> Void
    @Environment(LifeStore.self) private var life
    @Environment(OutsideThreadDoor.self) private var door
    @State private var failure: String?
    @State private var isBusy = false

    var body: some View {
        VStack(alignment: .leading, spacing: Metrics.Spacing.l) {
            VStack(alignment: .leading, spacing: Metrics.Spacing.s) {
                Text("In your words").font(.line).foregroundStyle(Palette.muted)
                Text(verbatim: saved.words).font(.titleLight).foregroundStyle(Palette.fg)
                    .fixedSize(horizontal: false, vertical: true).textSelection(.enabled)
            }
            SettingsFailure(text: failure)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .sheetScroll {
            SheetHeader(title: "Saved to memory", close: close)
        } buttons: {
            if let ref = saved.ref {
                Button("Remove") { preview(ref) }.buttonStyle(.pill(.quiet, isBusy: isBusy))
                    .disabled(isBusy || life.isOutOfReach)
                    .accessibilityIdentifier(AID.wordsRemove)
            }
        }
        .fittedSheet()
    }

    /// Life says what goes with the words before he confirms.
    private func preview(_ ref: String) {
        run {
            switch await life.previewDeletion(of: ref, said: saved.words) {
            case .failure(let error): failure = error.reason
            case .success(let preview):
                door.open(
                    .confirm(
                        .init(
                            title: "Remove this?", message: preview.warning, action: "Remove", isDestructive: true
                        ) {
                            run {
                                failure = await life.deleteSavedWords(ref, said: saved.words, as: preview)
                                if failure == nil { close() }
                            }
                        }))
            }
        }
    }

    private func run(_ action: @escaping @MainActor () async -> Void) {
        guard !isBusy else { return }
        (isBusy, failure) = (true, nil)
        Task {
            await action()
            isBusy = false
        }
    }
}
