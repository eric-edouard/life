import LifeUI
import LifeWire
import SwiftUI

/// One quiet capsule pill for a plugin annotation; tapping opens its detail sheet.
struct PluginAnnotationPill: View {
    private static let marks: [String: Glyph.Mark] = [
        "doc": .doc, "doc.text": .doc, "doc.plaintext": .doc, "note.text": .doc, "folder": .doc,
        "creditcard": .card, "card": .card,
        "mail": .mail, "envelope": .mail, "envelope.fill": .mail,
        "chat": .chat, "bubble": .chat, "bubble.left": .chat, "message": .chat,
        "phone": .phone,
        "person": .person,
        "clock": .clock,
        "wave": .wave, "waveform": .wave,
        "camera": .camera,
        "lock": .lock,
        "shield": .shield,
        "pencil": .pencil,
        "photo": .photo,
        "mic": .mic,
        "computer": .computer, "mac": .computer, "macbook": .computer, "desktopcomputer": .computer,
        "chevron.left.forwardslash.chevron.right": .computer,
        "settings": .settings, "gear": .settings, "gearshape": .settings,
        "search": .search, "magnifyingglass": .search,
        "archive": .archive, "archivebox": .archive,
        "sparkle": .sparkle, "sparkles": .sparkle,
        "bell": .bell,
        "link": .open, "globe": .open, "open": .open,
        "tag": .pinned, "pinned": .pinned,
        "exclamationmark.triangle": .alert, "alert": .alert,
        "checkmark.seal": .tick, "tick": .tick,
        "info": .info, "info.circle": .info,
        "calendar": .calendar,
        "bookmark": .bookmark,
        "pin": .pin, "mappin": .pin,
        "heart": .heart,
        "key": .key,
        "apps": .apps,
    ]

    let annotation: PluginAnnotation
    let onTap: (PluginAnnotation) -> Void

    var body: some View {
        let colors = Self.colors(for: annotation.tone)
        Button {
            onTap(annotation)
        } label: {
            HStack(spacing: Metrics.Spacing.xs) {
                if let mark = Self.mark(for: annotation.symbol) {
                    Glyph(mark, size: Metrics.Spacing.m)
                }
                Text(annotation.label).font(.meta).lineLimit(1)
            }
            .foregroundStyle(colors.fg)
            .padding(.horizontal, Metrics.Spacing.s)
            .padding(.vertical, Metrics.Spacing.xs)
            .background(colors.bg, in: .capsule)
        }
        .buttonStyle(.plain)
        .accessibilityLabel(annotation.label)
    }

    private static func mark(for raw: String?) -> Glyph.Mark? {
        guard let key = raw?.trimmingCharacters(in: .whitespacesAndNewlines) else { return nil }
        return marks[key]
    }

    private static func colors(for tone: PluginAnnotation.Tone) -> (fg: Color, bg: Color) {
        switch tone {
        case .info: (Palette.ai, Palette.ai.opacity(Metrics.Opacity.wash))
        case .caution: (Palette.warn, Palette.warn.opacity(Metrics.Opacity.wash))
        case .warning: (Palette.flag, Palette.flag.opacity(Metrics.Opacity.wash))
        case .neutral, .unknown: (Palette.muted, Palette.wash)
        }
    }
}

/// Horizontal scrolling row of plugin annotation pills shared across messages, chats, drafts, people, and matters.
struct PluginAnnotationPills: View {
    let annotations: [PluginAnnotation]
    var alignment: Alignment = .leading
    let onTap: (PluginAnnotation) -> Void

    var body: some View {
        if !annotations.isEmpty {
            ScrollView(.horizontal, showsIndicators: false) {
                HStack(spacing: Metrics.Spacing.xs) {
                    ForEach(Array(annotations.enumerated()), id: \.offset) { _, annotation in
                        PluginAnnotationPill(annotation: annotation, onTap: onTap)
                    }
                }
                .frame(maxWidth: .infinity, alignment: alignment)
            }
        }
    }
}
