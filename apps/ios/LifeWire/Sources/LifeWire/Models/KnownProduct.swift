/// A product, company or part of Life that the app can name by its mark: every source, AI, recipient, connected app and
/// site this version knows. `ProductTile` draws it; anything else is its first letter there. The one lookup from Life's
/// ids and names to a mark; where each mark comes from is in `assets/marks`.
public enum KnownProduct: String, CaseIterable, Sendable {
    case whatsapp, imessage, line, telegram, messenger, instagram, linkedin, phone, mail, gmail, notes, photos,
        health = "apple-health", screenTime = "screen", github, git
    case claude, chatgpt, openRouter = "openrouter", allModels = "allmodels", antigravity, cursor, openCode =
        "opencode",
        pi, kiro, grok, gemini, perplexity, vsCode = "vscode"
    case microsoft, apple, google, facebook, onePassword = "1password"
    /// Life's own: drawn by its glyphs, not an asset.
    case life, pendant = "voice", toldLife = "told-life", agentReports = "agent"

    /// By Life's id: a source or network, a memory AI, T3's driver of an account, or T3's id of an account added later,
    /// `<driver>_<12 hex>`.
    public init?(id: String?) {
        guard let driver = id?.prefix(while: { $0 != "_" }) else { return nil }
        switch driver {
        case "claudeAgent": self = .claude
        case "codex": self = .chatgpt
        default: self.init(rawValue: String(driver))
        }
    }

    /// Whole names only: a person or another company may start with any of these words.
    private static let appNames: [String: Self] = [
        "life": .life, "life for iphone": .life, "life for android": .life, "claude": .claude, "claude.ai": .claude,
        "claude code": .claude, "claude desktop": .claude, "chatgpt": .chatgpt, "openai": .chatgpt,
        "codex": .chatgpt, "codex cli": .chatgpt, "openrouter": .openRouter, "allmodels": .allModels,
        "allmodels.io": .allModels, "antigravity": .antigravity, "cursor": .cursor, "opencode": .openCode,
        "kiro": .kiro, "grok": .grok, "gemini": .gemini, "gemini cli": .gemini, "perplexity": .perplexity,
        "visual studio code": .vsCode,
    ]

    /// By the name an app or an account gives itself, less what it adds in brackets: "Claude Code (life)".
    public init?(appName: String) {
        let name = appName.lowercased().split(separator: " (", maxSplits: 1).first.map(String.init) ?? ""
        guard let found = Self.appNames[name] else { return nil }
        self = found
    }

    private static let sites: [String: Self] = [
        "claude.ai": .claude, "claude.com": .claude, "anthropic.com": .claude, "chatgpt.com": .chatgpt,
        "openai.com": .chatgpt, "openrouter.ai": .openRouter, "allmodels.io": .allModels, "cursor.com": .cursor,
        "kiro.dev": .kiro, "grok.com": .grok, "x.ai": .grok, "perplexity.ai": .perplexity, "github.com": .github,
        "google.com": .google,
        "microsoft.com": .microsoft, "microsoftonline.com": .microsoft, "live.com": .microsoft, "apple.com": .apple,
        "icloud.com": .apple, "linkedin.com": .linkedin, "instagram.com": .instagram, "facebook.com": .facebook,
        "messenger.com": .messenger, "whatsapp.com": .whatsapp, "telegram.org": .telegram, "line.me": .line,
        "1password.com": .onePassword,
    ]

    /// By a site's host, its own domain or one under it: a mark never vouches for "google.com.example".
    public init?(host: String) {
        let host = host.lowercased()
        guard let found = Self.sites.first(where: { host == $0.key || host.hasSuffix(".\($0.key)") }) else {
            return nil
        }
        self = found.value
    }

    /// Its mark's name in the asset catalogs; nil for Life's own.
    public var asset: String? {
        switch self {
        case .life, .pendant, .toldLife, .agentReports: nil
        case .claude: "claude.mark"
        case .chatgpt: "openai.mark"
        case .openRouter, .allModels, .antigravity, .cursor, .openCode, .pi, .kiro, .grok, .gemini:
            "provider.\(rawValue)"
        case .whatsapp, .messenger, .telegram, .linkedin: "network.\(rawValue)"
        case .health: "product.health"
        case .screenTime: "product.screen-time"
        default: "product.\(rawValue)"
        }
    }

    /// Drawn in the several colours its asset holds; every other mark takes `color`.
    public var isManyColoured: Bool { [.photos, .gmail, .instagram, .microsoft].contains(self) }

    /// The quiet tile every mark sits on.
    public static let well = ChatColours.Pair(dark: 0x1b1d21, light: 0xffffff)
    /// A black brand's mark, and Life's own: Life's ink.
    public static let ink = ChatColours.Pair(dark: 0xfff8ea, light: 0x0d0e11)

    /// The brand's own colour, moved only as far as it takes to read on `well` (`KnownProductTests`): its mark, and
    /// the line it draws on the Privacy map.
    public var color: ChatColours.Pair {
        switch self {
        case .whatsapp: .init(dark: 0x25d366, light: 0x0f8f4c)
        case .imessage, .phone: .init(dark: 0x34da50, light: 0x1c9c38)
        case .line: .init(dark: 0x06c755, light: 0x04963f)
        case .telegram: .init(dark: 0x2aabee, light: 0x1c82b8)
        case .messenger, .facebook: .init(dark: 0x4e8dff, light: 0x0866ff)
        case .instagram: .init(dark: 0xf0568f, light: 0xc32a78)
        case .linkedin: .init(dark: 0x4b9be8, light: 0x0a66c2)
        case .mail: .init(dark: 0x4aa8ff, light: 0x1677d8)
        case .gmail: .init(dark: 0xea5a4c, light: 0xd93025)
        case .notes: .init(dark: 0xffd257, light: 0xb07a00)
        case .photos: .init(dark: 0xef7fa6, light: 0xc2467a)
        case .health: .init(dark: 0xff6189, light: 0xd6275c)
        case .screenTime: .init(dark: 0x8f8bff, light: 0x5650d6)
        case .git: .init(dark: 0xf4573f, light: 0xd8321f)
        case .claude: .init(dark: 0xd97757, light: 0xc15f3c)
        case .openRouter: .init(dark: 0xa9b7ce, light: 0x56657d)
        case .antigravity: .init(dark: 0x6f9bd3, light: 0x3f74b5)
        case .kiro: .init(dark: 0xa97bff, light: 0x8036f0)
        case .gemini: .init(dark: 0xab95d1, light: 0x7a5fa3)
        case .perplexity: .init(dark: 0x45b3c1, light: 0x20808d)
        case .vsCode: .init(dark: 0x3a9fe6, light: 0x007acc)
        case .microsoft: .init(dark: 0x3aa0ee, light: 0x0078d4)
        case .google: .init(dark: 0x6ba0ff, light: 0x3b78e7)
        case .onePassword: .init(dark: 0x5b91ff, light: 0x145fe4)
        case .pendant: .init(dark: 0xc4c7cf, light: 0x555963)
        case .agentReports: .init(dark: 0x9aa8ec, light: 0x33468f)
        case .chatgpt, .github, .allModels, .cursor, .openCode, .pi, .grok, .apple, .life, .toldLife: Self.ink
        }
    }
}
