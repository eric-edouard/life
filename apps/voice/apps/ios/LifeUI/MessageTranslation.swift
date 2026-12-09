import Foundation
import LifeConnector
import SwiftUI
import Translation

/// A message translated by the owner's language rule, shared by chat pages and cards.
public struct MessageTranslation: View {
    public let text: String
    public let languages: [String]?
    public let translateInto: String?
    public var isRequested: Bool
    @Environment(\.messageTranslationOwner) private var owner
    @State private var translated: String?
    @State private var showsOriginal = false
    @State private var isMissing = false
    @State private var download: TranslationSession.Configuration?

    public init(text: String, languages: [String]? = nil, translateInto: String? = nil, isRequested: Bool = false) {
        (self.text, self.languages, self.translateInto, self.isRequested) = (
            text, languages, translateInto, isRequested
        )
    }

    private var source: String? { ChatLanguage.detect(text) }
    private var target: String? { translateInto ?? owner?.translateInto }
    private var shouldTranslate: Bool {
        target != nil && (isRequested || ChatLanguage.isTranslated(source, owner: languages ?? owner?.languages))
    }
    private var key: String { [text, source ?? "", target ?? "", String(shouldTranslate)].joined(separator: "|") }

    public var body: some View {
        Group {
            if shouldTranslate, let source, let target {
                VStack(alignment: .leading, spacing: Metrics.Spacing.xs) {
                    if let translated {
                        Button {
                            showsOriginal.toggle()
                        } label: {
                            VStack(alignment: .leading, spacing: Metrics.Spacing.xs) {
                                Text(showsOriginal ? text : translated).font(.line)
                                // TODO(words): Gemini supplies the translation attribution.
                                Text(
                                    "TODO: Translated from \(Locale.current.localizedString(forLanguageCode: source) ?? source)"
                                )
                                .font(.meta)
                            }
                        }.buttonStyle(.plain)
                    } else if isMissing {
                        Button("Download") {
                            download = .init(source: .init(identifier: source), target: .init(identifier: target))
                        }.font(.line)
                    } else {
                        ShimmerText(text: Text("Translating…")).font(.meta)
                    }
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
        showsOriginal = false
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
