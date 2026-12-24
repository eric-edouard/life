import LifeWire
import LifeUI
import QuickLook
import SwiftUI
import ImageIO
import UniformTypeIdentifiers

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
    /// What the tile it grew from already showed (a chat photo's thumb): drawn at once while the file comes.
    var preview: UIImage?
}

/// One file, full page, pushed over the thread: its name as the page's title, then the file on the page's own ground,
/// in either theme. A photo is drawn at once, pinch to zoom; anything else (a PDF, a document, a video…) is the system's
/// Quick Look, which takes seconds to start and shows a blank white page meanwhile. The stack's back button and swipe
/// take it back.
struct FilePage: View {
    let presentation: FilePresentation
    @Environment(LifeStore.self) private var life
    @Environment(\.pageID) private var pageID
    /// Nil while it comes from Life; `.none` once Life had no file to give.
    @State private var url: URL??
    /// The photo, decoded off the main thread, when the file is one.
    @State private var photo: UIImage?

    var body: some View {
        VStack(alignment: .leading, spacing: Metrics.Spacing.s) {
            switch url {
            case .none:
                if let preview = presentation.preview {
                    // The thumb it grew from, fitted as the file will be; the file fades in over it.
                    Image(uiImage: preview).resizable().scaledToFit()
                        .frame(maxWidth: .infinity, maxHeight: .infinity)
                        .ignoresSafeArea(edges: .bottom)
                        // Under the title, clear of the photo's middle and of the tabs at the foot.
                        .overlay(alignment: .top) { Spinner(size: .small).padding(Metrics.Spacing.s) }
                        .accessibilityLabel(presentation.name)
                } else {
                    Color.clear
                }
            case .some(.none):
                Text("Life couldn’t open this file.").font(.line).foregroundStyle(Palette.muted)
                    .frame(maxWidth: .infinity, maxHeight: .infinity)
            case .some(.some(let url)):
                Group {
                    if let photo {
                        ZoomablePhoto(image: photo, label: presentation.name)
                    } else {
                        QuickLookView(url: url)
                    }
                }
                .ignoresSafeArea(edges: .bottom)
                .transition(Motion.replaces)
            }
        }
        .padding(.top, Metrics.Spacing.s)
        // Outside the padding, so the spinner reaches the screen's edges and centres on it.
        .overlay { if url == nil, presentation.preview == nil { PageLoading() } }
        .motion(Motion.standard, value: url == nil)
        .background(Palette.bg.ignoresSafeArea())
        .navigationTitle(presentation.name)
        .navigationBarTitleDisplayMode(.inline)
        .task(id: presentation.id) {
            guard let pageID else { return url = .some(nil) }
            let file = await life.fileOnPhone(presentation, pageID: pageID)
            if let file { photo = await Self.photo(at: file) }
            url = .some(file)
        }
    }
}

extension FilePage {
    /// The file as a photo ready to draw, when it is an image the phone decodes (an animated GIF stays Quick Look's):
    /// decoded at most 4096 px on its long side, turned upright, so a 48 MP photo costs tens of MB, not hundreds.
    @concurrent nonisolated static func photo(at url: URL) async -> UIImage? {
        guard let source = CGImageSourceCreateWithURL(url as CFURL, nil),
            let identifier = CGImageSourceGetType(source) as String?,
            let type = UTType(identifier), type.conforms(to: .image),
            // A made picture's name has no extension Quick Look could read: its GIF is drawn still.
            !type.conforms(to: .gif) || url.pathExtension.isEmpty
        else { return nil }
        let options: [CFString: Any] = [
            kCGImageSourceCreateThumbnailFromImageAlways: true,
            kCGImageSourceCreateThumbnailWithTransform: true,
            kCGImageSourceShouldCacheImmediately: true,
            kCGImageSourceThumbnailMaxPixelSize: 4096,
        ]
        guard let image = CGImageSourceCreateThumbnailAtIndex(source, 0, options as CFDictionary) else { return nil }
        return UIImage(cgImage: image)
    }
}

/// A photo fitted to the page, pinch or double-tap to zoom.
private struct ZoomablePhoto: UIViewRepresentable {
    let image: UIImage
    let label: String

    func makeUIView(context: Context) -> UIScrollView {
        let scroll = UIScrollView()
        scroll.backgroundColor = .clear
        scroll.minimumZoomScale = 1
        scroll.maximumZoomScale = 5
        scroll.showsVerticalScrollIndicator = false
        scroll.showsHorizontalScrollIndicator = false
        scroll.contentInsetAdjustmentBehavior = .never
        scroll.delegate = context.coordinator
        let view = UIImageView(image: image)
        view.contentMode = .scaleAspectFit
        view.translatesAutoresizingMaskIntoConstraints = false
        view.isAccessibilityElement = true
        view.accessibilityTraits = .image
        view.accessibilityLabel = label
        scroll.addSubview(view)
        NSLayoutConstraint.activate([
            view.widthAnchor.constraint(equalTo: scroll.frameLayoutGuide.widthAnchor),
            view.heightAnchor.constraint(equalTo: scroll.frameLayoutGuide.heightAnchor),
            view.leadingAnchor.constraint(equalTo: scroll.contentLayoutGuide.leadingAnchor),
            view.trailingAnchor.constraint(equalTo: scroll.contentLayoutGuide.trailingAnchor),
            view.topAnchor.constraint(equalTo: scroll.contentLayoutGuide.topAnchor),
            view.bottomAnchor.constraint(equalTo: scroll.contentLayoutGuide.bottomAnchor),
        ])
        context.coordinator.photo = view
        let doubleTap = UITapGestureRecognizer(
            target: context.coordinator, action: #selector(Coordinator.zoom(_:)))
        doubleTap.numberOfTapsRequired = 2
        scroll.addGestureRecognizer(doubleTap)
        return scroll
    }

    func updateUIView(_ scroll: UIScrollView, context: Context) {
        context.coordinator.photo?.image = image
    }

    func makeCoordinator() -> Coordinator { Coordinator() }

    final class Coordinator: NSObject, UIScrollViewDelegate {
        weak var photo: UIImageView?

        func viewForZooming(in _: UIScrollView) -> UIView? { photo }

        /// Two and a half times in, around the tap; twice again, back to the whole photo.
        @objc func zoom(_ tap: UITapGestureRecognizer) {
            guard let scroll = tap.view as? UIScrollView else { return }
            if scroll.zoomScale > scroll.minimumZoomScale {
                scroll.setZoomScale(scroll.minimumZoomScale, animated: true)
            } else {
                let point = tap.location(in: photo)
                let size = CGSize(width: scroll.bounds.width / 2.5, height: scroll.bounds.height / 2.5)
                let rect = CGRect(
                    origin: CGPoint(x: point.x - size.width / 2, y: point.y - size.height / 2), size: size)
                scroll.zoom(to: rect, animated: true)
            }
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
