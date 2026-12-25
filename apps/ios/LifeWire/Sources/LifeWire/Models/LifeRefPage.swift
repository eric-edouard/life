/// Chat links always open chat. Use `forLink` to keep whole matter links open even with a held card.
public enum LifeRefPage: Sendable, Equatable {
    case artifact, ask, chat, evidence, matter, profile, voices

    public init(_ ref: String, kind: String? = nil, hasHeldAsk: Bool = false) {
        if ref == "voices" {
            self = .voices
        } else if ArtifactRef(parsing: ref) != nil {
            self = .artifact
        } else if ref.hasPrefix("chat:") {
            self = .chat
        } else if hasHeldAsk || kind == "requestForOwner" || ref.hasPrefix("fix:") || ref.hasPrefix("move:") {
            self = .ask
        } else {
            let parsed: LifeRef = .init(ref)
            switch kind.flatMap(LifeRef.Kind.init(rawValue:)) ?? parsed.kind {
            case .requestForOwner: self = .ask
            case .matter: self = parsed.isThread ? .evidence : .matter
            case .person where LifeRef.isPersonRef(ref) && (parsed.part == nil || parsed.part == "now"): self = .profile
            default: self = .evidence
            }
        }
    }

    /// A profile ref as `ProfilePresentation` takes it: the person's, less `/now` (`person:maya/now` -> `person:maya`).
    public static func profileRef(of ref: String) -> String {
        ref.hasSuffix("/now") ? String(ref.dropLast("/now".count)) : ref
    }

    /// Tapped `life:` or deep link (`RootView.open`): whole matter links keep `.matter` past a held "looks done" check.
    public static func forLink(_ ref: String, kind: String? = nil, hasHeldAsk: Bool = false) -> Self {
        let read: LifeRef = .init(ref)
        let isMatter: Bool = (kind == "matter" || (kind == nil && read.kind == .matter)) && !read.isThread
        return Self(ref, kind: kind, hasHeldAsk: !isMatter && hasHeldAsk)
    }

    /// Whether tapping this ref in an answer pushes a full-screen page instead of inline expansion.
    public static func opensFullScreenFromAnswer(_ ref: String, hasHeldAsk: Bool) -> Bool {
        let page: Self = .forLink(ref, hasHeldAsk: hasHeldAsk)
        return page == .artifact || page == .matter || page == .profile || page == .chat || page == .voices
            || (page == .ask && (hasHeldAsk || ref.hasPrefix("dec_")))
    }
}
