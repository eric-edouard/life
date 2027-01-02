import LifeWire
import SwiftUI
import Translation
import UIKit

/// A photo's or a video's thumbnail where a draft draws it, or a loader of it: the chat page and the card page load
/// chat files by their token (`form=thumb`) and a draft's own files by card and index (`GET /files/<card>/<n>?form=thumb`,
/// a video's poster frame; none where the host can't make one, a Windows PC without ffmpeg); the
/// notification hands none and each tile waits, drawn at its final size.
public struct DraftThumbnails {
    public enum Source: Hashable, Sendable {
        case chatFile(token: String)
        case draftFile(card: String, index: Int)
        case requestFile(id: String)
        case reviewFile(card: String, index: Int, sha256: String)

        /// Its key in `Thumbnails`: a chat file's shares its chat bubble's.
        var key: String? {
            switch self {
            case .chatFile(let token): token
            case .draftFile(let card, let index): "\(card)/\(index)"
            case .requestFile, .reviewFile: nil
            }
        }
    }

    public let load: @MainActor (Source) async -> UIImage?

    @preconcurrency public init(load: @escaping @MainActor (Source) async -> UIImage?) { self.load = load }
}

/// One thumbnail, at its final size from the start (a row never grows when its picture lands): the picture once loaded,
/// a video with its play mark; its file's name for VoiceOver ("Photo", as Life names a file with none).
struct DraftThumb: View {
    let source: DraftThumbnails.Source
    let name: String
    let isVideo: Bool
    let loader: DraftThumbnails?
    /// With its key: a tile reused for another file never keeps the last one's picture.
    @State private var loaded: (source: DraftThumbnails.Source, image: UIImage)?
    /// Decoded once while the app runs (`Thumbnails`): drawn at once when the tile comes back.
    private var image: UIImage? {
        loaded.flatMap { $0.source == source ? $0.image : nil } ?? source.key.flatMap { Thumbnails.image($0) }
    }

    var body: some View {
        ZStack {
            Palette.tint
            if let image {
                Image(uiImage: image).resizable().scaledToFill()
            } else {
                Glyph(isVideo ? .play : .photo, size: Metrics.Chat.badge).foregroundStyle(Palette.muted)
            }
            if isVideo, image != nil {
                Glyph(.play, size: Metrics.Chat.badge).foregroundStyle(Palette.fg)
            }
        }
        .frame(width: Metrics.attachTile, height: Metrics.attachTile)
        .clipShape(.rect(cornerRadius: Metrics.Radius.control))
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(name)
        .task(id: source) {
            guard image == nil, let loader,
                let image = await loader.load(source)
            else { return }
            if let key = source.key { Thumbnails.keep(image, for: key) }
            loaded = (source, image)
        }
    }
}

/// One photo entry of a draft for swipe paging across related draft images.
public struct DraftPhotoItem: Sendable, Equatable {
    public let index: Int
    public let name: String

    public init(index: Int, name: String) {
        self.index = index
        self.name = name
    }
}

/// What a tap on a draft's file does where the app draws it (the notification's draft opens none): opens the
/// `index`th file of card `card` full page, growing from the view `zoomFrom` names in `namespace`.
public struct DraftFileOpening {
    public let open: (_ card: String, _ index: Int, _ name: String, _ zoomFrom: String) -> Void
    public let namespace: Namespace.ID
    public let openChat: ((_ token: String, _ name: String, _ zoomFrom: String) -> Void)?
    public let openPhotos:
        ((_ card: String, _ items: [DraftPhotoItem], _ initialIndex: Int, _ zoomFrom: String) -> Void)?

    public init(
        open: @escaping (_ card: String, _ index: Int, _ name: String, _ zoomFrom: String) -> Void,
        namespace: Namespace.ID,
        openChat: ((_ token: String, _ name: String, _ zoomFrom: String) -> Void)? = nil,
        openPhotos: ((_ card: String, _ items: [DraftPhotoItem], _ initialIndex: Int, _ zoomFrom: String) -> Void)? =
            nil
    ) {
        self.open = open
        self.namespace = namespace
        self.openChat = openChat
        self.openPhotos = openPhotos
    }
}

extension EnvironmentValues {
    @Entry public var draftFileOpening: DraftFileOpening?
}

/// Apple's on-device Translation, the app's one door to it, both ways: a message into his language (`MessageTranslation`),
/// his words into a chat's and back (the composer). The words never leave the phone. It translates only between
/// languages the phone already holds; else it throws.
public enum OnDeviceTranslation {
    public static func translate(_ text: String, from source: Locale.Language, to target: Locale.Language) async throws
        -> String
    {
        try await TranslationSession(installedSource: source, target: target).translate(text).targetText
    }
}

extension View {
    /// Once `pair` is set, the system's own prompt asks him to download its languages for Translation (nothing when
    /// they are there); then `done`, downloaded or not. The one door to a download.
    @preconcurrency
    public func downloadsTranslation(
        _ pair: TranslationSession.Configuration?, then done: @escaping @MainActor @Sendable () async -> Void
    ) -> some View {
        translationTask(pair) { @concurrent session in
            do {
                try await session.prepareTranslation()
            } catch {
                // Downloaded or not, `done` still runs so the caller can clear the configuration.
            }
            await done()
        }
    }
}

/// A draft's delivery line: small, on his side, under his last bubble.
struct DeliveryLineStyle: ViewModifier {
    func body(content: Content) -> some View {
        content.font(.meta).labelStyle(.titleAndIcon).frame(maxWidth: .infinity, alignment: .trailing)
            .padding(.top, Metrics.Spacing.optical).transition(.opacity)
    }
}
