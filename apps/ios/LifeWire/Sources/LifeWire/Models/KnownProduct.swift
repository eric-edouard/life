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

    /// By Life's id: a source or network, a memory AI, T3's driver of an account.
    public init?(id: String?) {
        switch id {
        case "claudeAgent": self = .claude
        case "codex": self = .chatgpt
        case let id?: self.init(rawValue: id)
        case nil: return nil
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

    /// Its mark's name in the asset catalogs, drawn in one colour; nil for Life's own.
    public var asset: String? {
        switch self {
        case .life, .pendant, .toldLife, .agentReports: nil
        case .claude: "claude.mark"
        case .chatgpt: "openai.mark"
        case .openRouter, .allModels, .antigravity, .cursor, .openCode, .pi, .kiro, .grok, .gemini:
            "provider.\(rawValue)"
        case .whatsapp, .messenger, .instagram, .gmail: "network.\(rawValue)"
        case .health: "product.health"
        case .screenTime: "product.screen-time"
        default: "product.\(rawValue)"
        }
    }

    /// The tile of a black brand, of Life's own and of anything unknown: black in light, a grey that shows on black.
    public static let ink = ChatColours.Pair(dark: 0x59616b, light: 0x24292f)

    /// Its tile: the brand's own colour, deepened only where white on it would not read (`KnownProductTests`).
    public var tile: ChatColours.Pair {
        switch self {
        case .whatsapp: .init(0x1fa855)
        case .imessage: .init(0x2ba84a)
        case .line: .init(0x05a647)
        case .telegram: .init(0x229ed9)
        case .messenger, .facebook: .init(0x0866ff)
        case .instagram: .init(0xe4405f)
        case .linkedin: .init(0x0a66c2)
        case .phone: .init(0x2a9d47)
        case .mail: .init(0x1a8cff)
        case .gmail: .init(0xea4335)
        case .notes: .init(0xb98500)
        case .photos: .init(0xc2559d)
        case .health: .init(0xf0375c)
        case .screenTime: .init(0x5856d6)
        case .git: .init(0xf05032)
        case .claude: .init(0xd97757)
        case .chatgpt: .init(0x10a37f)
        case .openRouter: .init(0x64748b)
        case .antigravity: .init(0x5b87bf)
        case .kiro: .init(0x9046ff)
        case .gemini: .init(0x8e75b2)
        case .perplexity: .init(0x20808d)
        case .vsCode: .init(0x007acc)
        case .microsoft: .init(0x5e5e5e)
        case .google: .init(0x4285f4)
        case .onePassword: .init(0x145fe4)
        case .github, .allModels, .cursor, .openCode, .pi, .grok, .apple, .life, .pendant, .toldLife, .agentReports:
            Self.ink
        }
    }
}
