import LifeWire
import SwiftUI
import UIKit

/// SF Pro (system font) for all legible reading and UI text (`<= 19 pt`) with continuous optical sizing and true
/// italics; DM Sans (`isDisplay: true`, variable `opsz` + `wght` with true italics) for large titles (`>= 24 pt`);
/// system monospace for code and timestamps. Every text uses one step of this scale via `.font(.step)` so Dynamic Type updates live.
public struct TypeStep: Equatable {
    let size: CGFloat
    let weight: CGFloat
    let style: UIFont.TextStyle
    var hasFixedDigits = false
    /// The system's monospaced face (`--font-mono`), for code in a context.
    var isMono = false
    /// Large display/accent headlines (`>= 24 pt`) use the brand accent face; all reading/body steps use SF Pro.
    var isDisplay = false
    var basic: String?
    var lineSpacing: CGFloat? = nil

    static func live(
        _ name: String, style: UIFont.TextStyle, isMono: Bool = false, isDisplay: Bool = false
    ) -> TypeStep {
        let defaults = DesignCatalog.builtIn
        return TypeStep(
            size: defaults.number(name + ".size"), weight: defaults.number(name + ".weight"), style: style,
            isMono: isMono, isDisplay: isDisplay, basic: name)
    }

    /// The step as his own text and spacing have it.
    public func resolved(_ catalog: DesignCatalog) -> TypeStep {
        guard let basic else { return self }
        return TypeStep(
            size: catalog.number(basic + ".size"), weight: catalog.number(basic + ".weight"), style: style,
            isMono: isMono, isDisplay: isDisplay, basic: basic)
    }

    // The scale (docs/brand.md, Type; tokens.css `--text-*`): weights 450, 600 and 650.
    /// A `phrase` block and a level-one heading of Life's answer.
    public static let greeting = live("greeting", style: .largeTitle, isDisplay: true)
    public static let threadBody = live("answer.body", style: .body)
    public static let threadStrong = live("answer.strong", style: .body)
    public static let threadHeading2 = live("answer.heading2", style: .title1, isDisplay: true)
    public static let threadHeading3 = live("answer.heading3", style: .title2, isDisplay: true)
    public static let threadSecondary = live("thread.secondary", style: .body)
    public static let threadCaption = live("thread.caption", style: .caption1)
    public static let ownerMessage = live("owner.message", style: .body)
    public static let answerCode = live("answer.code", style: .footnote, isMono: true)
    /// A profile's name, the question a card puts, a figure, a screen's name.
    public static let profileName = TypeStep(size: 26, weight: 650, style: .title2, isDisplay: true)
    /// A navigation bar's large title ("Messaging"), the system's 34 pt in DM Sans, as the greeting.
    public static let largeTitle = TypeStep(size: 34, weight: 650, style: .largeTitle, isDisplay: true)
    /// Settings' first screen: how Life is, in two or three words.
    public static let settingsState = TypeStep(size: 44, weight: 600, style: .largeTitle, isDisplay: true)
    /// A Settings page's title, and a sheet's or a figure's inside it.
    public static let settingsTitle = TypeStep(size: 30, weight: 600, style: .title1, isDisplay: true)
    public static let settingsFigure = TypeStep(size: 26, weight: 600, style: .title2, isDisplay: true)
    /// The Home Screen widget: a card's title in small and medium, then in large; its largest words, and the minutes to an
    /// event in small; those minutes in medium, then in large.
    public static let widgetTitle = TypeStep(size: 24, weight: 600, style: .title2, isDisplay: true)
    public static let widgetTitleLarge = TypeStep(size: 28, weight: 600, style: .title1, isDisplay: true)
    public static let widgetHeadline = TypeStep(size: 36, weight: 600, style: .largeTitle, isDisplay: true)
    public static let widgetMinutes = TypeStep(size: 56, weight: 600, style: .largeTitle, isDisplay: true)
    public static let widgetMinutesLarge = TypeStep(size: 84, weight: 600, style: .largeTitle, isDisplay: true)
    /// Full-screen onboarding headline and supporting lead copy.
    public static let onboardingTitle = TypeStep(
        size: 30, weight: 650, style: .largeTitle, isDisplay: true, lineSpacing: 2)
    public static let onboardingLead = TypeStep(size: 17, weight: 450, style: .body, lineSpacing: 5)
    /// The lines he reads aloud, held at arm's length.
    public static let onboardingRead = TypeStep(size: 19, weight: 600, style: .title3, lineSpacing: 9)
    /// An unfolded header, words he or someone said.
    public static let header = TypeStep(size: 19, weight: 650, style: .title3)
    /// Spoken clip transcript (`--text-header` at reading weight, comfortable line spacing).
    public static let clipTranscript = TypeStep(size: 19, weight: 450, style: .title3, lineSpacing: 6)
    /// A row's title, a name, a heading in Life's Markdown.
    public static let rowTitle = TypeStep(size: 16, weight: 600, style: .body)
    /// The figure or quoted words inside a row's clause: the title's size at body weight.
    public static let titleLight = TypeStep(size: 16, weight: 450, style: .body)
    /// Body.
    public static let body15 = TypeStep(size: 15, weight: 450, style: .body, lineSpacing: 4)
    /// Body that matters: the thing to do, every button's label.
    public static let bodyStrong = TypeStep(size: 15, weight: 600, style: .body)
    public static let bodyBold = TypeStep(size: 15, weight: 650, style: .body)
    /// A row's line: secondary text, a context, a row's value, a chip.
    public static let line = TypeStep(size: 13.5, weight: 450, style: .footnote, lineSpacing: 2.5)
    public static let lineStrong = TypeStep(size: 13.5, weight: 600, style: .footnote)
    /// A section heading, a link, the small label over a block.
    public static let heading = TypeStep(size: 13, weight: 600, style: .footnote)
    /// Meta: a badge, a time, a tile's app name.
    public static let meta = TypeStep(size: 11.5, weight: 450, style: .caption2)
    public static let metaStrong = TypeStep(size: 11.5, weight: 650, style: .caption2)

    public static let monoTime = TypeStep(size: 13, weight: 450, style: .footnote, hasFixedDigits: true)
    public static let monoDetail = TypeStep(size: 11.5, weight: 450, style: .caption1, hasFixedDigits: true)
    /// Code inside a context's sentence, a context's code block, and a line of the live log.
    public static let codeInline = TypeStep(size: 13.5, weight: 450, style: .footnote, isMono: true)
    /// A one-use pairing code shown large so it can be read at a glance or copied.
    public static let pairingCode: TypeStep = .init(
        size: profileName.size, weight: profileName.weight, style: .title2, isMono: true)
    /// A Vault recovery key grouped in monospace so each character can be read and typed back reliably.
    public static let recoveryKey = TypeStep(size: 17, weight: 450, style: .body, isMono: true)

    /// Maps our numeric CSS weight (450 / 600 / 650) cleanly to Apple's `UIFont.Weight` scale for SF Pro.
    private var systemWeight: UIFont.Weight {
        switch weight {
        case ..<420: .regular
        case ..<520: .regular
        case ..<620: .semibold
        default: .bold
        }
    }

    /// The step at a Dynamic Type size. Body/UI text uses native SF Pro (with true italics & optical sizing);
    /// large display titles (`isDisplay`) use the brand accent face.
    public func font(at size: DynamicTypeSize, italic: Bool = false) -> Font {
        let font = Font(uiFont(at: size, italic: italic))
        return hasFixedDigits ? font.monospacedDigit() : font
    }

    /// The step's face at a Dynamic Type size, for UIKit text (`SelectableText`, the navigation bar's titles).
    public func uiFont(at size: DynamicTypeSize, italic: Bool = false) -> UIFont {
        let base: UIFont
        if isMono {
            let mono = UIFont.monospacedSystemFont(
                ofSize: self.size, weight: UIFont.Weight(rawValue: (weight - 450) / 500))
            #if targetEnvironment(macCatalyst)
                let descriptor = mono.fontDescriptor.withSymbolicTraits(.traitItalic) ?? mono.fontDescriptor
                base = italic ? UIFont(descriptor: descriptor, size: self.size) : mono
            #else
                let slant = CGAffineTransform(a: 1, b: 0, c: 0.21, d: 1, tx: 0, ty: 0)
                base = italic ? UIFont(descriptor: mono.fontDescriptor.withMatrix(slant), size: self.size) : mono
            #endif
        } else if isDisplay {
            let opsz = min(max(self.size, 9), 40)
            let descriptor = UIFontDescriptor(fontAttributes: [
                .name: italic ? "DMSans-9ptItalic" : "DMSans-9ptRegular",
                // Variation axes by four-character tags: `wght` and `opsz`.
                kCTFontVariationAttribute as UIFontDescriptor.AttributeName: [
                    0x7767_6874: weight,
                    0x6F70_737A: opsz,
                ],
            ])
            base = UIFont(descriptor: descriptor, size: self.size)
        } else {
            let system = UIFont.systemFont(ofSize: self.size, weight: systemWeight)
            // Weight and slant together: `withSymbolicTraits` alone drops the weight, so bold italic read regular.
            let slanted: [UIFontDescriptor.TraitKey: Any] = [
                .weight: systemWeight, .symbolic: UIFontDescriptor.SymbolicTraits.traitItalic.rawValue,
            ]
            base =
                italic
                ? UIFont(descriptor: system.fontDescriptor.addingAttributes([.traits: slanted]), size: self.size)
                : system
        }
        let category = size.contentSizeCategory
        return UIFontMetrics(forTextStyle: style).scaledFont(
            for: base, compatibleWith: UITraitCollection(preferredContentSizeCategory: category))
    }
}

extension EnvironmentValues {
    @Entry public var designCatalog = DesignCatalog.builtIn
}

private struct TypeModifier: ViewModifier {
    let step: TypeStep
    @Environment(\.dynamicTypeSize) private var size

    @Environment(\.designCatalog) private var catalog

    func body(content: Content) -> some View {
        content.font(step.resolved(catalog).font(at: size))
            .transformEnvironment(\.lineSpacing) {
                if let basic = step.basic {
                    $0 = catalog.number(basic + ".lineSpacing")
                } else if let spacing = step.lineSpacing {
                    $0 = spacing
                }
            }
    }
}

extension View {
    /// Text in a step of the type scale.
    public func font(_ step: TypeStep) -> some View { modifier(TypeModifier(step: step)) }

    /// A small label over a block: sentence case, 13 point, 600.
    public func label() -> some View { font(.heading) }
}

extension DynamicTypeSize {
    /// The UIKit category of a SwiftUI Dynamic Type size, for `UIFontMetrics`.
    fileprivate var contentSizeCategory: UIContentSizeCategory {
        switch self {
        case .xSmall: .extraSmall
        case .small: .small
        case .medium: .medium
        case .large: .large
        case .xLarge: .extraLarge
        case .xxLarge: .extraExtraLarge
        case .xxxLarge: .extraExtraExtraLarge
        case .accessibility1: .accessibilityMedium
        case .accessibility2: .accessibilityLarge
        case .accessibility3: .accessibilityExtraLarge
        case .accessibility4: .accessibilityExtraExtraLarge
        case .accessibility5: .accessibilityExtraExtraExtraLarge
        @unknown default: .large
        }
    }
}
