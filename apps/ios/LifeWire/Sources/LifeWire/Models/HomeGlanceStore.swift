import Foundation

/// The Home Screen widget's two files: the copy the app keeps, and the copy the widget last drew from. Each is read when
/// needed and never held: the app may start before the phone's first unlock, when neither can be read yet.
public struct HomeGlanceStore: Sendable {
    /// What one change of the copy did.
    public struct Kept: Sendable {
        public let glance: HomeGlance
        /// When the cards it replaces were read.
        public let lastReadAt: Date?
        /// Whether the widget is worth reloading for it.
        public let isNews: Bool
    }

    private let copy: URL
    private let drawn: URL

    public init(in folder: URL) {
        (copy, drawn) = (folder.appending(path: "home-glance.json"), folder.appending(path: "home-glance-drawn.json"))
    }

    /// Nil before the first copy, before the phone's first unlock since a restart, once iOS cleared the caches, or from
    /// a build that wrote it in another shape.
    public func load() -> HomeGlance? { read(copy) }

    /// Makes `change` to `target`'s copy; another pairing's is left behind, never added to. Nil when it says nothing new.
    /// `reloaded`: what the widget was last asked to draw, before it says it did.
    public func keep(
        for target: PairingTarget, now: Date, reloaded: HomeGlance?, _ change: (inout HomeGlance) -> Void
    ) -> Kept? {
        let kept = load().flatMap { $0.isFrom(target) ? $0 : nil }
        var next = kept ?? HomeGlance(for: target)
        change(&next)
        let isNews = next.isNews(over: reloaded, at: now) && next.isNews(over: read(drawn), at: now)
        guard isNews || next.isWorthKeeping(over: kept) else { return nil }
        write(next, to: copy)
        return Kept(glance: next, lastReadAt: kept?.cards?.readAt, isNews: isNews)
    }

    /// The widget drew from `glance`; from none, nothing it drew before is kept either.
    public func saveDrawn(_ glance: HomeGlance?) {
        if let glance { write(glance, to: drawn) } else { remove(drawn) }
    }

    public func clear() {
        remove(copy)
        remove(drawn)
    }

    private func read(_ file: URL) -> HomeGlance? {
        do {
            return try JSONDecoder().decode(HomeGlance.self, from: Data(contentsOf: file))
        } catch {
            return nil
        }
    }

    private func write(_ glance: HomeGlance, to file: URL) {
        #if os(iOS)
            let options: Data.WritingOptions = [.atomic, .completeFileProtectionUntilFirstUserAuthentication]
        #else
            let options: Data.WritingOptions = [.atomic]
        #endif
        do {
            try FileManager.default.createDirectory(
                at: file.deletingLastPathComponent(), withIntermediateDirectories: true)
            try JSONEncoder().encode(glance).write(to: file, options: options)
        } catch {
            // A copy: the next read writes it again.
        }
    }

    private func remove(_ file: URL) {
        do {
            try FileManager.default.removeItem(at: file)
        } catch {
            // Never written, or cleared by iOS.
        }
    }
}
