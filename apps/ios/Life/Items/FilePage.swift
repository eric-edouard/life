import AVFoundation
import AVKit
import ImageIO
import LifeNavigation
import LifeWebPreview
import LifeUI
import LifeWire
import Photos
import QuickLook
import SwiftUI
import UniformTypeIdentifiers
import WebKit

/// One attachment shown inside `FilePage`: its display name, where its bytes come from, and an optional
/// already-decoded preview thumbnail (drawn immediately while the full file loads).
struct FileItem: Identifiable {
    enum Source {
        /// A photo or file of his ask (`GET /files/<id>`).
        case ask(ThreadFile)
        /// The `index`th file of card `card`'s draft (`GET /files/<card>/<index>`).
        case card(String, index: Int)
        /// A kept picture linked by owner request `card` (`GET /files/<id>`), kept only for this page.
        case requestFile(card: String, file: ThreadFile)
        /// A bound review/proof file of owner request `card` (`GET /files/<card>/review/<index>`), kept only for this page.
        case reviewFile(card: String, index: Int, sha256: String)
        /// A chat message's file by its token (`GET /chat-files/<token>?form=full`).
        case chat(String)
        /// A side chat message's file (`GET /plugin-chat/files/<id>`), kept only for this page (`PageTempFiles`).
        case pluginChat(ThreadFile)

        var stableID: String {
            switch self {
            case .ask(let file): "ask:\(file.id)"
            case .card(let card, let index): "card:\(card)/\(index)"
            case .requestFile(let card, let file): "request-file:\(card)/\(file.id)"
            case .reviewFile(let card, let index, let sha256): "review:\(card)/\(index)/\(sha256)"
            case .chat(let token): "chat:\(token)"
            case .pluginChat(let file): "plugin-chat:\(file.id)"
            }
        }
    }

    let id: String
    let name: String
    let source: Source
    /// What the tile it grew from already showed (a chat photo's thumb): drawn at once while the file comes.
    var preview: UIImage?

    /// Whether it should be a picture, before its bytes say: Save stands in the header from the start.
    var isPictureExpected: Bool {
        if let type = UTType(filenameExtension: (name as NSString).pathExtension), !type.isDynamic {
            return type.conforms(to: .image)
        }
        return switch source {
        case .ask(let file), .requestFile(_, let file), .pluginChat(let file): file.isImage
        case .card, .reviewFile, .chat: preview != nil
        }
    }

    init(id: String? = nil, name: String, source: Source, preview: UIImage? = nil) {
        self.id = id ?? source.stableID
        self.name = name
        self.source = source
        self.preview = preview
    }
}

/// One file or a swipeable gallery of related attachments, opened full page over the thread.
/// Reusable by V5 (chat, ask, draft, pictures) and V2 (owner request gallery).
struct FilePresentation: Identifiable {
    typealias Source = FileItem.Source

    let id = UUID()
    let items: [FileItem]
    let initialIndex: Int

    /// Single-item initializer (existing callers).
    init(name: String, source: Source, preview: UIImage? = nil) {
        self.items = [FileItem(name: name, source: source, preview: preview)]
        self.initialIndex = 0
    }

    /// Multi-item paging initializer (swipeable related images / V2 gallery).
    init(items: [FileItem], initialIndex: Int = 0) {
        self.items = items
        self.initialIndex = AttachmentPager(count: items.count, initialIndex: initialIndex).index
    }
}

extension View {
    /// Files and web previews share one native header, including while loading or retrying.
    func attachmentHeader(_ title: String) -> some View {
        self
            .frame(maxWidth: .infinity, maxHeight: .infinity)
            .scrollEdgeEffectStyle(.soft, for: .vertical)
            .background(Palette.bg.ignoresSafeArea())
            .navigationTitle(title)
            .navigationBarTitleDisplayMode(.inline)
            .toolbar(.visible, for: .navigationBar)
            .toolbar(.hidden, for: .tabBar)
    }
}

/// Shared attachment viewer pushed over the thread: images with pinch/double-tap zoom and swipe paging across related
/// images, videos with native `AVPlayerViewController` controls, untrusted HTML in an isolated `ArtifactPreviewWebKit`
/// sandbox (zero scripts, zero external loads, zero privileged bridge), and documents in Quick Look.
struct FilePage: View {
    let presentation: FilePresentation
    @State private var pager: AttachmentPager
    @State private var activeIndex: Int?
    @State private var availableFiles: [String: LoadedFile] = [:]

    init(presentation: FilePresentation) {
        self.presentation = presentation
        let initial = AttachmentPager(count: presentation.items.count, initialIndex: presentation.initialIndex)
        _pager = State(initialValue: initial)
        _activeIndex = State(initialValue: presentation.items.isEmpty ? nil : initial.index)
    }

    private var currentItem: FileItem? {
        guard presentation.items.indices.contains(pager.index) else { return nil }
        return presentation.items[pager.index]
    }

    var body: some View {
        Group {
            if presentation.items.isEmpty {
                Text("Life couldn’t open this file.")
                    .font(.line)
                    .foregroundStyle(Palette.muted)
                    .frame(maxWidth: .infinity, maxHeight: .infinity)
            } else if presentation.items.count == 1 {
                FileItemPage(item: presentation.items[0], isActive: true)
            } else {
                ScrollView(.horizontal) {
                    LazyHStack(spacing: Metrics.Spacing.zero) {
                        ForEach(Array(presentation.items.enumerated()), id: \.offset) { index, item in
                            FileItemPage(item: item, isActive: pager.index == index)
                                .containerRelativeFrame([.horizontal, .vertical])
                                .id(index)
                        }
                    }
                    .scrollTargetLayout()
                }
                .scrollIndicators(.hidden)
                .scrollTargetBehavior(.paging)
                .scrollPosition(id: $activeIndex)
                .onChange(of: activeIndex) { _, newValue in
                    guard let newValue else { return }
                    pager.select(newValue)
                }
            }
        }
        .attachmentHeader(currentItem?.name ?? "File")
        .navigationSubtitle(pager.positionLabel ?? "")
        .onPreferenceChange(LoadedAttachment.self) { availableFiles = $0 }
        .toolbar {
            if let currentItem {
                let loaded = availableFiles[currentItem.id]
                if loaded?.isPicture ?? currentItem.isPictureExpected {
                    ToolbarItem(placement: .topBarTrailing) { SavePictureButton(url: loaded?.url).id(currentItem.id) }
                    ToolbarSpacer(.fixed, placement: .topBarTrailing)
                }
            }
            ToolbarItem(placement: .topBarTrailing) {
                if let currentItem, let url = availableFiles[currentItem.id]?.url {
                    ShareLink(item: url) { Glyph(.share, size: 22) }
                        .id(url)
                        .accessibilityLabel("Share")
                } else {
                    Button {
                        // Disabled until the attachment file finishes loading.
                    } label: {
                        Glyph(.share, size: 22)
                    }
                    .disabled(true)
                    .accessibilityLabel("Share")
                }
            }
        }
    }
}

/// Adds the picture in front to Photos, and ticks in place: nothing in the header moves. Asks to add only, never to read.
private struct SavePictureButton: View {
    /// Nil while it loads.
    let url: URL?
    @Environment(Toasts.self) private var toasts: Toasts?
    @Environment(\.phoneLayout) private var phoneLayout
    @State private var isSaving = false
    @State private var isSaved = false

    var body: some View {
        Button(action: tapped) {
            Glyph(isSaved ? .tick : .download, size: 22)
        }
        .disabled(url == nil || isSaving)
        .accessibilityLabel(isSaved ? "Saved to Photos" : "Save to Photos")
        .motion(Motion.react, value: isSaved)
        .haptic(.success, trigger: isSaved) { _, isSaved in isSaved }
        .task(id: isSaved) { await clearSaved() }
    }

    private func tapped() {
        guard let url else { return }
        isSaving = true
        Task {
            await save(url)
            isSaving = false
        }
    }

    private func clearSaved() async {
        guard isSaved else { return }
        do {
            try await Task.sleep(for: .seconds(2))
            isSaved = false
        } catch {
            // The page closed.
        }
    }

    private func save(_ url: URL) async {
        guard await PHPhotoLibrary.requestAuthorization(for: .addOnly) == .authorized else {
            // A Mac app has no settings page of its own to open.
            let isMac = phoneLayout == .desktop
            post(
                Toast(
                    mark: .alert, title: "Life can’t add to Photos",
                    detail: isMac ? "Allow it in System Settings" : nil,
                    action: isMac ? nil : .init(label: "Allow") { openAppSettings() }))
            return
        }
        do {
            try await Self.addToPhotos(url)
            isSaved = true
        } catch {
            post(
                Toast(
                    mark: .alert, title: "Couldn’t save the picture",
                    detail: error.isOutOfSpace ? PhoneCopy.phoneIsFull : nil))
        }
    }

    private func post(_ toast: Toast) { toasts?.post(toast, about: .notice("savePicture"), stay: .seconds(5)) }

    /// The file itself, so Photos keeps its full size and dates. Off the main actor: Photos runs the change on its own queue.
    @concurrent nonisolated private static func addToPhotos(_ url: URL) async throws {
        try await PHPhotoLibrary.shared().performChanges {
            PHAssetCreationRequest.forAsset().addResource(with: .photo, fileURL: url, options: nil)
        }
    }
}

/// A file on the phone, and whether its bytes are a picture's.
private struct LoadedFile: Equatable {
    let url: URL
    let isPicture: Bool
}

/// A lazy page publishes only its original local file. A neighbouring thumbnail can never be shared.
private struct LoadedAttachment: PreferenceKey {
    static let defaultValue: [String: LoadedFile] = [:]

    static func reduce(value: inout [String: LoadedFile], nextValue: () -> [String: LoadedFile]) {
        value.merge(nextValue(), uniquingKeysWith: { _, latest in latest })
    }
}

/// One attachment slot inside `FilePage`: loads on demand, supports retry on failure and reconnect, and renders by kind.
private struct FileItemPage: View {
    private enum Content {
        case photo(UIImage)
        case video(URL)
        case html(Data, WKContentRuleList)
        case document(URL)
    }

    private enum Phase {
        case loading
        case ready(Content)
        case failed(String)

        var isLoading: Bool {
            if case .loading = self { return true }
            return false
        }

        var isFailed: Bool {
            if case .failed = self { return true }
            return false
        }
    }

    let item: FileItem
    let isActive: Bool
    @Environment(LifeStore.self) private var life
    @Environment(\.pageID) private var pageID
    @State private var phase: Phase = .loading
    @State private var localFile: LoadedFile?
    @State private var reloadAttempt = 0

    var body: some View {
        VStack(alignment: .leading, spacing: Metrics.Spacing.s) {
            switch phase {
            case .loading:
                if let preview = item.preview {
                    // The thumb it grew from, fitted as the file will be; the file fades in over it.
                    Image(uiImage: preview).resizable().scaledToFit()
                        .frame(maxWidth: .infinity, maxHeight: .infinity)
                        .ignoresSafeArea(edges: .bottom)
                        // Under the title, clear of the photo's middle and of the tabs at the foot.
                        .overlay(alignment: .top) { Spinner(size: .small).padding(Metrics.Spacing.s) }
                        .accessibilityLabel(item.name)
                } else {
                    Color.clear
                }
            case .failed(let message):
                VStack(spacing: Metrics.Spacing.m) {
                    Text(message)
                        .font(.line)
                        .foregroundStyle(Palette.muted)
                        .multilineTextAlignment(.center)
                    Button(PhoneCopy.tryAgain) { reloadAttempt += 1 }
                        .buttonStyle(.pill(.quiet, size: .compact))
                        .fixedSize()
                }
                .padding(Metrics.Spacing.m)
                .frame(maxWidth: .infinity, maxHeight: .infinity)
            case .ready(let content):
                Group {
                    switch content {
                    case .photo(let image):
                        ZoomablePhoto(image: image, label: item.name, isActive: isActive)
                    case .video(let url):
                        NativeVideoView(url: url, isActive: isActive)
                    case .html(let data, let ruleList):
                        IsolatedHTMLView(documentData: data, contentRuleList: ruleList)
                    case .document(let url):
                        QuickLookView(url: url)
                    }
                }
                .ignoresSafeArea(edges: .bottom)
                .transition(Motion.replaces)
            }
        }
        .overlay { if phase.isLoading, item.preview == nil { PageLoading() } }
        .motion(Motion.standard, value: phase.isLoading)
        .onChange(of: life.isOutOfReach) { wasOut, isOut in
            if wasOut, !isOut, phase.isFailed {
                reloadAttempt += 1
            }
        }
        .preference(key: LoadedAttachment.self, value: localFile.map { [item.id: $0] } ?? [:])
        .task(id: "\(item.id):\(reloadAttempt)") {
            await load()
        }
    }

    private static func isVideoPlayable(at url: URL) async -> Bool {
        let asset = AVURLAsset(url: url)
        do {
            return try await asset.load(.isPlayable)
        } catch {
            return false
        }
    }

    private func load() async {
        localFile = nil
        phase = .loading
        guard let pageID else {
            phase = .failed("Life couldn’t open this file.")
            return
        }
        guard let file = await life.fileOnPhone(item, pageID: pageID) else {
            guard !Task.isCancelled else { return }
            phase = .failed("Life couldn’t open this file.")
            return
        }
        guard !Task.isCancelled else { return }
        localFile = LoadedFile(url: file, isPicture: FilePage.pictureType(of: file) != nil)
        let header = AttachmentKind.headerBytes(of: file)
        switch AttachmentKind.classify(url: file, headerBytes: header) {
        case .image:
            if let photo = await FilePage.photo(at: file) {
                guard !Task.isCancelled else { return }
                phase = .ready(.photo(photo))
            } else {
                guard !Task.isCancelled else { return }
                phase = .ready(.document(file))
            }
        case .video:
            let isPlayable = await Self.isVideoPlayable(at: file)
            guard !Task.isCancelled else { return }
            if isPlayable {
                phase = .ready(.video(file))
            } else {
                phase = .failed("Life couldn’t play this video.")
            }
        case .html:
            // Fail closed: untrusted HTML never falls through to Quick Look.
            switch AttachmentHTMLPreview.read(at: file) {
            case .ready(let data):
                guard let ruleList = await ArtifactPreviewWebKit.compileBlockingRules() else {
                    guard !Task.isCancelled else { return }
                    phase = .failed("Life couldn’t open this HTML file safely.")
                    return
                }
                guard !Task.isCancelled else { return }
                phase = .ready(.html(data, ruleList))
            case .tooLarge:
                phase = .failed("This HTML file is too large to preview.")
            case .unreadable:
                phase = .failed("Life couldn’t open this HTML file.")
            }
        case .document:
            phase = .ready(.document(file))
        }
    }
}

extension FilePage {
    /// The kind of picture its bytes hold, whatever its name; nil for any other file.
    nonisolated static func pictureType(of url: URL) -> UTType? {
        CGImageSourceCreateWithURL(url as CFURL, nil).flatMap(CGImageSourceGetType)
            .flatMap { UTType($0 as String) }.flatMap { $0.conforms(to: .image) ? $0 : nil }
    }

    /// The file as a photo ready to draw, when it is an image the phone decodes (an animated GIF stays Quick Look's):
    /// decoded at most 4096 px on its long side, turned upright, so a 48 MP photo costs tens of MB, not hundreds.
    @concurrent nonisolated static func photo(at url: URL) async -> UIImage? {
        guard let type = pictureType(of: url), !type.conforms(to: .gif),
            let source = CGImageSourceCreateWithURL(url as CFURL, nil)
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

/// A photo fitted to the page, pinch or double-tap to zoom. Resets zoom when swiped off-screen.
private struct ZoomablePhoto: UIViewRepresentable {
    let image: UIImage
    let label: String
    let isActive: Bool

    func makeUIView(context: Context) -> UIScrollView {
        let scroll = UIScrollView()
        scroll.backgroundColor = .clear
        scroll.minimumZoomScale = 1
        scroll.maximumZoomScale = 5
        scroll.bouncesZoom = true
        scroll.alwaysBounceHorizontal = false
        scroll.alwaysBounceVertical = false
        scroll.showsVerticalScrollIndicator = false
        scroll.showsHorizontalScrollIndicator = false
        scroll.topEdgeEffect.style = .soft
        scroll.bottomEdgeEffect.style = .soft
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
        context.coordinator.photo?.accessibilityLabel = label
        if !isActive, scroll.zoomScale > scroll.minimumZoomScale {
            scroll.setZoomScale(scroll.minimumZoomScale, animated: false)
        }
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

        deinit {
            // Explicit deinitializer for SwiftLint `required_deinit`.
        }
    }
}

/// Real native video player with iOS transport controls (play/pause, scrubber, skip, mute, AirPlay, PiP).
/// Pauses on swipe away and releases the player item on dismantle before `PageTempFiles` deletes the temp file.
private struct NativeVideoView: UIViewControllerRepresentable {
    let url: URL
    let isActive: Bool

    func makeUIViewController(context: Context) -> AVPlayerViewController {
        let controller = AVPlayerViewController()
        controller.showsPlaybackControls = true
        controller.allowsPictureInPicturePlayback = true
        controller.view.backgroundColor = .clear
        let player = AVPlayer(url: url)
        controller.player = player
        context.coordinator.url = url
        return controller
    }

    func updateUIViewController(_ controller: AVPlayerViewController, context: Context) {
        if context.coordinator.url != url {
            context.coordinator.url = url
            controller.player?.pause()
            controller.player?.replaceCurrentItem(with: AVPlayerItem(url: url))
        }
        if !isActive {
            controller.player?.pause()
        }
    }

    static func dismantleUIViewController(_ controller: AVPlayerViewController, coordinator _: Coordinator) {
        controller.player?.pause()
        controller.player?.replaceCurrentItem(with: nil)
        controller.player = nil
    }

    func makeCoordinator() -> Coordinator { Coordinator(url: url) }

    final class Coordinator {
        var url: URL
        init(url: URL) { self.url = url }

        deinit {
            // Explicit deinitializer for SwiftLint `required_deinit`.
        }
    }
}

/// Isolated offline HTML attachment view reusing `ArtifactPreviewWebKit`: zero scripts, fail-closed network blocking,
/// non-persistent store, zero popups and zero native JS bridges.
private struct IsolatedHTMLView: UIViewRepresentable {
    final class Coordinator: NSObject, WKNavigationDelegate, WKUIDelegate {
        var didLoad = false

        func webView(
            _: WKWebView,
            decidePolicyFor navigationAction: WKNavigationAction,
            preferences: WKWebpagePreferences
        ) async -> (WKNavigationActionPolicy, WKWebpagePreferences) {
            await Task.yield()
            return ArtifactPreviewWebKit.decidePolicy(
                for: navigationAction, preferences: preferences, allowsPageScripts: false)
        }

        func webView(
            _: WKWebView,
            createWebViewWith _: WKWebViewConfiguration,
            for _: WKNavigationAction,
            windowFeatures _: WKWindowFeatures
        ) -> WKWebView? {
            nil
        }

        deinit {
            // Explicit deinitializer for SwiftLint `required_deinit`.
        }
    }

    let documentData: Data
    let contentRuleList: WKContentRuleList

    static func dismantleUIView(_ uiView: WKWebView, coordinator: Coordinator) {
        coordinator.didLoad = false
        uiView.stopLoading()
        uiView.navigationDelegate = nil
        uiView.uiDelegate = nil
        uiView.configuration.userContentController.removeAllContentRuleLists()
        uiView.configuration.userContentController.removeAllUserScripts()
    }

    func makeCoordinator() -> Coordinator { Coordinator() }

    func makeUIView(context: Context) -> WKWebView {
        let configuration = ArtifactPreviewWebKit.makeConfiguration(
            documentData: documentData,
            contentRuleList: contentRuleList,
            allowsPageScripts: false
        )
        let view = WKWebView(frame: .zero, configuration: configuration)
        view.isOpaque = false
        view.backgroundColor = .clear
        view.scrollView.backgroundColor = .clear
        view.scrollView.topEdgeEffect.style = .soft
        view.scrollView.bottomEdgeEffect.style = .soft
        view.navigationDelegate = context.coordinator
        view.uiDelegate = context.coordinator
        return view
    }

    func updateUIView(_ uiView: WKWebView, context: Context) {
        guard !context.coordinator.didLoad else { return }
        context.coordinator.didLoad = true
        uiView.loadHTMLString(AttachmentHTMLPreview.outerHTML, baseURL: nil)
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

        deinit {
            // Explicit deinitializer for SwiftLint `required_deinit`.
        }
    }
}
