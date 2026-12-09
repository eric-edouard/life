import LifeConnector
import LifeUI
import QuickLook
import SwiftUI

/// A file opened from where it shows (his ask's tile, a draft card's chip, a chat page's bubble): which file, and where its bytes come from.
struct FilePresentation: Identifiable {
    enum Source {
        /// A photo or file of his ask (`GET /files/<id>`).
        case ask(ThreadFile)
        /// The `index`th file of card `card`'s draft (`GET /files/<card>/<index>`).
        case card(String, index: Int)
        /// A chat message's file by its token (`GET /chat-files/<token>?form=full`).
        case chat(String)
    }

    let id = UUID()
    let name: String
    let source: Source
}

/// One file, full page, pushed over the thread: its name as the page's title, then the system's Quick Look of it (a
/// PDF, a photo, a document, a video…) on the page's own ground, in either theme. The stack's back button and swipe take
/// it back.
struct FilePage: View {
    let presentation: FilePresentation
    @Environment(LifeStore.self) private var life
    @Environment(\.pageID) private var pageID
    /// Nil while it comes from Life; `.none` once Life had no file to give.
    @State private var url: URL??

    var body: some View {
        VStack(alignment: .leading, spacing: Metrics.Spacing.s) {
            // A chat's file is Messaging's: its out-of-reach mark heads it as on every Messaging screen.
            if case .chat = presentation.source {
                MessagingOutOfReach().padding(.horizontal, Metrics.Spacing.l)
            }
            switch url {
            case .none:
                Spinner().frame(maxWidth: .infinity, maxHeight: .infinity)
            case .some(.none):
                Text("Life couldn't open this file.").font(.line).foregroundStyle(Palette.muted)
                    .frame(maxWidth: .infinity, maxHeight: .infinity)
            case .some(.some(let url)):
                QuickLookView(url: url).ignoresSafeArea(edges: .bottom)
            }
        }
        .padding(.top, Metrics.Spacing.s)
        .background(Palette.bg.ignoresSafeArea())
        .navigationTitle(presentation.name)
        .navigationBarTitleDisplayMode(.inline)
        .task(id: presentation.id) {
            guard let pageID else { return url = .some(nil) }
            url = .some(await life.fileOnPhone(presentation, pageID: pageID))
        }
    }
}

/// The system's Quick Look of one file on the phone, drawn in place.
private struct QuickLookView: UIViewControllerRepresentable {
    let url: URL

    func makeUIViewController(context: Context) -> QLPreviewController {
        let controller = InPagePreview()
        controller.dataSource = context.coordinator
        // The page's ground under the file, never Quick Look's own grey.
        controller.view.backgroundColor = .clear
        return controller
    }

    /// Quick Look leaving the status bar to the page, so it follows the theme (its own is white on a light page).
    final class InPagePreview: QLPreviewController {
        override var preferredStatusBarStyle: UIStatusBarStyle { .default }
    }

    func updateUIViewController(_ controller: QLPreviewController, context: Context) {
        guard context.coordinator.url != url else { return }
        context.coordinator.url = url
        controller.reloadData()
    }

    func makeCoordinator() -> Coordinator { Coordinator(url: url) }

    final class Coordinator: NSObject, QLPreviewControllerDataSource {
        var url: URL
        init(url: URL) { self.url = url }
        func numberOfPreviewItems(in _: QLPreviewController) -> Int { 1 }
        func previewController(_: QLPreviewController, previewItemAt _: Int) -> any QLPreviewItem { url as NSURL }
    }
}
