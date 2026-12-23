import LifeNavigation
import LifeUI
import SwiftUI

/// A source's tile: its colour and mark while Life reads it, quiet when off, faint when hidden or stopped.
struct SourceIcon: View {
    let source: DataSource
    var size = Metrics.Settings.sourceIcon

    /// The picture of each source this app knows, by Life's id; any other is its first letter.
    private static let looks: [String: (hue: String, mark: Glyph.Mark?)] = [
        "whatsapp": ("sage", .bubble), "imessage": ("sage", .bubble), "telegram": ("sky", .plane),
        "line": ("sage", nil), "instagram": ("rose", nil), "messenger": ("sky", nil), "linkedin": ("sky", nil),
        "phone": ("sage", .phone), "mail": ("sky", .mail), "gmail": ("rose", .mail),
        "notes": ("amber", .doc), "photos": ("rose", .photo), "voice": ("silver", .pendant),
        "screen": ("orchid", .clock), "apple-health": ("rose", .heart), "github": ("silver", nil),
        "git": ("silver", nil), "claude": ("amber", nil), "chatgpt": ("teal", nil),
        "told-life": ("silver", .bubble),
    ]

    static func color(_ source: DataSource) -> Color {
        let hue = looks[source.id]?.hue ?? "silver"
        return Palette.faceHues.first { $0.name == hue }?.color ?? Palette.frame
    }

    var body: some View {
        Group {
            if let mark = Self.looks[source.id]?.mark {
                Glyph(mark, size: size * 0.55)
            } else {
                Text(source.name.prefix(1).uppercased()).font(size < Metrics.tapTarget ? .lineStrong : .settingsFigure)
            }
        }
        .foregroundStyle(source.isOn ? Palette.bg : Palette.muted)
        .frame(width: size, height: size)
        .background(source.isOn ? Self.color(source) : Palette.tint, in: .rect(cornerRadius: size * 0.27))
        .opacity(source.isOn && (source.isHidden || source.problem != nil) ? Metrics.Opacity.dim : 1)
        .accessibilityHidden(true)
    }
}
