import LifeWire
import Foundation
import SwiftUI
import Translation

/// A message translated by the owner's language rule, shared by chat pages and cards.
public struct MessageTranslation: View {
    public let text: String
    public let languages: [String]?
    public let translateInto: String?
    private let sharedVisibility: Binding<MessageTranslationVisibility>?
    @Environment(\.messageTranslationOwner) private var owner
    @State private var translated: String?
    // periphery:ignore - read through `$`, which Periphery misses on `@State`
    @State private var localVisibility = MessageTranslationVisibility.automatic
    @State private var isMissing = false
    @State private var download: TranslationSession.Configuration?

    public init(
        text: String, languages: [String]? = nil, translateInto: String? = nil,
        visibility: Binding<MessageTranslationVisibility>? = nil
    ) {
        (self.text, self.languages, self.translateInto, self.sharedVisibility) = (
            text, languages, translateInto, visibility
        )
    }

    private var visibility: Binding<MessageTranslationVisibility> { sharedVisibility ?? $localVisibility }
    private var isShown: Bool { visibility.wrappedValue.isShown(automatically: shouldTranslate) }
    private var source: String? { ChatLanguage.detect(text) }
    private var target: String? { translateInto ?? owner?.translateInto }
    private var shouldTranslate: Bool {
        target != nil && ChatLanguage.isTranslated(source, owner: languages ?? owner?.languages)
    }
    private var key: String { [text, source ?? "", target ?? "", String(shouldTranslate)].joined(separator: "|") }

    public var body: some View {
        Group {
            if shouldTranslate, let source, let target {
                VStack(alignment: .leading, spacing: Metrics.Spacing.xs) {
                    if isShown, translated == nil {
                        if isMissing {
                            Button("Download") {
                                download = .init(source: .init(identifier: source), target: .init(identifier: target))
                            }.font(.line)
                        } else {
                            ShimmerText(text: Text(GlanceCopy.translating)).font(.meta)
                        }
                    }
                    Button {
                        visibility.wrappedValue.toggle(automatically: shouldTranslate)
                    } label: {
                        VStack(alignment: .leading, spacing: Metrics.Spacing.xs) {
                            if isShown, let translated {
                                Text(translated).font(.line).textSelection(.enabled)
                            }
                            Text(
                                isShown
                                    ? "Translated from \(Locale.current.localizedString(forLanguageCode: source) ?? source) · Show original"
                                    : "Original · Show translation"
                            ).font(.meta)
                        }
                    }.buttonStyle(.plain)
                }.foregroundStyle(Palette.muted)
            }
        }
        .task(id: key) { await translate() }
        .downloadsTranslation(download) {
            download = nil; await translate()
        }
    }

    private func translate() async {
        translated = nil
        isMissing = false
        guard shouldTranslate, let source, let target else { return }
        do {
            let value = try await OnDeviceTranslation.translate(
                text, from: .init(identifier: source), to: .init(identifier: target))
            guard !Task.isCancelled else { return }
            translated = value
        } catch {
            guard !Task.isCancelled else { return }
            isMissing = true
        }
    }
}

extension EnvironmentValues {
    @Entry public var messageTranslationOwner: ChatList.Owner?
}
