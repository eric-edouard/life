import LifeWire
import ContextMarkdown
import SwiftUI

// Life's words as components: Markdown in the app's type and a quote's source row. Life's answer blocks are the app's
// `DesignSystem/*Block.swift`, each mirroring its library drawing.

/// Markdown as `ContextMarkdown` reads it, drawn in the app's type. Its words are `SelectableText`, a run of text blocks
/// to each view, so a long press selects in place across paragraphs and lists; a quote or code block selects on its own
/// and a table's cells copy whole.

/// Where a quote came from, under its bar: the channel's icon, who, where and when ("Relay Co, Mail, 7 Dec"), and a
/// the `open` mark when it opens the message (his ask of 7 Dec 2026).

/// The UIKit faces of one passage's inline runs, and its colour.
struct InlineFaces: Equatable {
    var body: UIFont
    var bold: UIFont
    var italic: UIFont
    var boldItalic: UIFont
    var code: UIFont
    var color: UIColor
    var draftDestinations: Set<String> = []
    var allowsLinks = true
}

extension NSMutableAttributedString {
    /// Sets one paragraph style over the whole string (keeping any the runs set): line spacing, the hanging indent of
    /// a list item or quote, and the space before its first line. Its later lines hang under its words.
    @discardableResult
    func styled(lineSpacing: CGFloat, indent: CGFloat = 0, firstLine: CGFloat? = nil, before: CGFloat = 0)
        -> Self
    {
        let style = NSMutableParagraphStyle()
        style.lineSpacing = lineSpacing
        style.headIndent = indent
        style.firstLineHeadIndent = firstLine ?? indent
        style.paragraphSpacingBefore = before
        if firstLine != nil { style.tabStops = [NSTextTab(textAlignment: .natural, location: indent)] }
        addAttribute(.paragraphStyle, value: style, range: NSRange(location: 0, length: length))
        let first = (string as NSString).paragraphRange(for: NSRange(location: 0, length: 0))
        if first.length < length, let later = style.mutableCopy() as? NSMutableParagraphStyle {
            later.firstLineHeadIndent = indent
            later.paragraphSpacingBefore = 0
            addAttribute(
                .paragraphStyle, value: later, range: NSRange(location: first.length, length: length - first.length))
        }
        return self
    }

    /// Adds `gap` before the string's first paragraph.
    func spaceBefore(_ gap: CGFloat) {
        guard length > 0 else { return }
        let range = (string as NSString).paragraphRange(for: NSRange(location: 0, length: 0))
        let style =
            (attribute(.paragraphStyle, at: 0, effectiveRange: nil) as? NSParagraphStyle)?.mutableCopy()
            as? NSMutableParagraphStyle ?? NSMutableParagraphStyle()
        style.paragraphSpacingBefore += gap
        addAttribute(.paragraphStyle, value: style, range: range)
    }
}

extension URL {
    /// A `life:` ref as a link `RootView` opens (`life-open:`), the one way to open a profile, an ask or a page; `name`,
    /// the words it was written under (a profile turn's words), after `#`.
    public static func lifeOpen(_ ref: String, name: String? = nil) -> URL? {
        let encoded = { (s: String) in s.addingPercentEncoding(withAllowedCharacters: .alphanumerics) ?? s }
        return URL(string: "life-open:" + encoded(ref) + (name.map { "#" + encoded($0) } ?? ""))
    }

    /// The `life:` ref a `lifeOpen` link names; nil for any other link.
    public static func lifeRef(_ url: URL) -> String? {
        guard url.scheme == "life-open" else { return nil }
        return url.absoluteString.dropFirst("life-open:".count).prefix { $0 != "#" }.removingPercentEncoding
    }

    /// The name a `lifeOpen` link was written under.
    public static func lifeName(_ url: URL) -> String? { url.fragment?.removingPercentEncoding }
}

extension ContextLink {
    /// The URL a tap on this link opens: a web or system one as it is, one of Life's things as `life-open:` (`name`,
    /// the words it was written under), the one scheme `RootView` and `AnswerView` read.
    func opening(name: String) -> URL? {
        switch self {
        case .web(let url), .system(let url): url
        case .life(let ref, _): .lifeOpen(ref, name: name)
        }
    }
}

extension [Inline] {
    /// The runs as one UIKit string in `faces`: what `SelectableText` draws. A web or system link opens; a `life:` name is
    /// bold and opens (`life-open:`).
    func styled(_ faces: InlineFaces) -> NSMutableAttributedString {
        reduce(into: NSMutableAttributedString()) { text, run in
            var attributes: [NSAttributedString.Key: Any] = [.foregroundColor: faces.color]
            let isBold = run.isBold || (faces.allowsLinks && { if case .life = run.link { true } else { false } }())
            attributes[.font] =
                run.isCode
                ? faces.code
                : isBold && run.isItalic
                    ? faces.boldItalic : isBold ? faces.bold : run.isItalic ? faces.italic : faces.body
            if run.isStrikethrough { attributes[.strikethroughStyle] = NSUnderlineStyle.single.rawValue }
            let linkBlue = Palette.faceHues.first { $0.name == "sky" }?.color ?? Palette.ai
            var arrowColor: UIColor?
            if faces.allowsLinks {
                switch run.link {
                case .web, .system:
                    attributes[.link] = run.link?.opening(name: run.text)
                    let color = UIColor(linkBlue)
                    attributes[.foregroundColor] = color
                    attributes[.underlineStyle] = NSUnderlineStyle.single.rawValue
                    arrowColor = color
                case .life(let ref, _) where faces.draftDestinations.contains(ref):
                    break
                case .life:
                    attributes[.link] = run.link?.opening(name: run.text)
                    attributes[.foregroundColor] = UIColor(Palette.ai)
                    attributes[.underlineStyle] = NSUnderlineStyle.single.rawValue
                    arrowColor = UIColor(Palette.ai)
                case nil: break
                }
            }
            text.append(NSAttributedString(string: run.text, attributes: attributes))
            if let arrowColor, let url = attributes[.link] {
                // Keep the arrow glued to the link with a thin space, without underlining the arrow itself.
                text.append(
                    NSAttributedString(
                        string: "\u{2060}\u{2009}\u{2197}",
                        attributes: [
                            .font: attributes[.font] ?? faces.body,
                            .foregroundColor: arrowColor,
                            .link: url,
                        ]))
            }
        }
    }
}

extension NSAttributedString {
    /// The UIKit string as SwiftUI `Text` draws it (a table's cell, which `Text` lays out in its `Grid`): its faces,
    /// colours, links and lines, so a cell's runs follow the one inline renderer, `[Inline].styled`.
    var forText: AttributedString {
        var out = AttributedString()
        enumerateAttributes(in: NSRange(location: 0, length: length)) { attributes, range, _ in
            var piece = AttributedString((string as NSString).substring(with: range))
            if let font = attributes[.font] as? UIFont { piece.font = Font(font as CTFont) }
            if let color = attributes[.foregroundColor] as? UIColor { piece.foregroundColor = Color(color) }
            piece.link = attributes[.link] as? URL
            if attributes[.underlineStyle] != nil { piece.underlineStyle = .single }
            if attributes[.strikethroughStyle] != nil { piece.strikethroughStyle = .single }
            out += piece
        }
        return out
    }
}
