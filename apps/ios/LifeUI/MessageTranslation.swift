import LifeWire
import Foundation
import SwiftUI
import Translation

/// What a message says in his language, inside its bubble: smaller and quieter than the words it stands under, on its own
/// soft inset behind the translate mark, so it never reads as something they wrote. The one look of a translation in a
/// bubble, his draft's or theirs (the owner, 23 Dec 2026).
public struct TranslationInset<Content: View>: View {
    /// The bubble's own ink (`ChatLook.ink`).
    let ink: Color
    @ViewBuilder let content: Content

    public init(ink: Color, @ViewBuilder content: () -> Content) { (self.ink, self.content) = (ink, content()) }

    public var body: some View {
        HStack(alignment: .firstTextBaseline, spacing: Metrics.Spacing.s) {
            Glyph(.translate, size: Metrics.pieSmall).accessibilityHidden(true)
                .alignmentGuide(.firstTextBaseline) { $0[.bottom] - 1 }
            content.font(.line).fixedSize(horizontal: false, vertical: true)
        }
        .foregroundStyle(ink.opacity(Metrics.Opacity.notSent))
        .padding(.horizontal, Metrics.Spacing.s).padding(.vertical, Metrics.Spacing.xs)
        .background(ink.opacity(Metrics.Opacity.wash / 2), in: .rect(cornerRadius: Metrics.Radius.control))
        // Its own air over it, so words with none keep their bubble as it is.
        .padding(.top, Metrics.Spacing.compact)
        .accessibilityElement(children: .combine)
    }
}

/// A received message's translation by the owner's language rule, in its bubble; nothing where it needs none. A chat has
/// it ready before the message is drawn (`MessageTranslations.prepare`), so its bubble is drawn once, at its final height.
public struct MessageTranslation: View {
    private let text: String
    private let ink: Color
    private let isShown: Bool
    @Environment(\.messageTranslationOwner) private var owner
    @State private var translated: String?
    @State private var isMissing = false
    @State private var download: TranslationSession.Configuration?

    public init(text: String, ink: Color = Palette.fg, isShown: Bool = true) {
        (self.text, self.ink, self.isShown) = (text, ink, isShown)
    }

    private var pair: MessageTranslations.Pair? { isShown ? MessageTranslations.pair(text, owner: owner) : nil }

    public var body: some View {
        ZStack(alignment: .leading) {
            if let pair {
                if let words = translated ?? MessageTranslations.kept(pair) {
                    TranslationInset(ink: ink) {
                        Text(words).multilineTextAlignment(.leading).accessibilityLabel(
                            "\(PhoneCopy.translation): \(words)")
                    }.transition(.opacity)
                } else if isMissing {
                    TranslationInset(ink: ink) {
                        Button("Download translation") {
                            download = .init(
                                source: .init(identifier: pair.source), target: .init(identifier: pair.target))
                        }.buttonStyle(.plain)
                    }.transition(.opacity)
                }
            }
        }
        // A stack, so its task runs with nothing drawn yet.
        .task(id: pair) { await translate() }
        .downloadsTranslation(download) {
            download = nil
            await translate()
        }
    }

    private func translate() async {
        (translated, isMissing) = (nil, false)
        guard let pair, MessageTranslations.kept(pair) == nil else { return }
        let words = await MessageTranslations.translate(pair)
        guard !Task.isCancelled else { return }
        Motion.animate(Motion.standard) { (translated, isMissing) = (words, words == nil) }
    }
}

extension EnvironmentValues {
    @Entry public var messageTranslationOwner: ChatList.Owner?
}

/// Messages translated on the phone, each once, kept in memory for the app's run: a row that comes back shows its
/// translation at once. Bounded; the system empties it under memory pressure.
@MainActor public enum MessageTranslations {
    /// One message's words and the two languages.
    struct Pair: Hashable, Sendable {
        let text: String
        let source: String
        let target: String
        fileprivate var key: NSString { "\(source) \(target) \(text)" as NSString }
    }

    private final class Kept { let words: String; init(_ words: String) { self.words = words } }
    private static let cache: NSCache<NSString, Kept> = {
        let cache = NSCache<NSString, Kept>()
        cache.countLimit = 2000
        return cache
    }()
    /// Being translated now: a row drawn meanwhile waits for the same one.
    private static var running: [Pair: Task<String?, Never>] = [:]

    /// What `text` is translated from and into for him; nil: he reads it as it is.
    static func pair(_ text: String, owner: ChatList.Owner?) -> Pair? {
        guard let owner, let target = owner.translateInto, let source = ChatLanguage.detect(text),
            ChatLanguage.isTranslated(source, owner: owner.languages)
        else { return nil }
        return Pair(text: text, source: source, target: target)
    }

    static func kept(_ pair: Pair) -> String? { cache.object(forKey: pair.key)?.words }

    /// Its translation; nil when the phone lacks the language. A row that left ends its wait, never the translation.
    static func translate(_ pair: Pair) async -> String? {
        if let words = kept(pair) { return words }
        if let task = running[pair] { return await task.value }
        let task = Task { () -> String? in
            let words = try? await OnDeviceTranslation.translate(
                pair.text, from: .init(identifier: pair.source), to: .init(identifier: pair.target))
            if let words { cache.setObject(Kept(words), forKey: pair.key) }
            running[pair] = nil
            return words
        }
        running[pair] = task
        return await task.value
    }

    /// Translates every one of `texts` he reads translated, in order, ahead of their rows.
    public static func prepare(_ texts: [String], owner: ChatList.Owner?) async {
        for text in texts {
            guard let pair = pair(text, owner: owner) else { continue }
            _ = await translate(pair)
        }
    }
}
