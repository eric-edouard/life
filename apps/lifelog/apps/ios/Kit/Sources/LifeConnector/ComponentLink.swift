import Foundation

/// A component link (docs/glossary.md), Debug builds only: `lifelog://component/<shown kind>?state=&layout=&props=`
/// opens the app on one shown kind, drawn from `props` (its JSON) in `state`, in the thread `layout`. Nil in a release
/// build and for anything malformed: a link from outside never reaches a view half-read.
public struct ComponentLink: Hashable, Sendable {
    public enum Layout: String, Sendable { case threaded, pager, mix }

    /// The cap on `props`: a component's values, never a payload.
    public static let maxProps = 16 * 1024

    /// The shown kind's list and its kind in it: `answer block: table` is `answer block`, `table`.
    public let list, kind: String
    public let state: String?
    public let layout: Layout?
    /// Valid JSON, at most `maxProps` bytes; nil: the component's defaults.
    public let props: Data?

    public init?(url: URL, isDebugBuild: Bool) {
        guard isDebugBuild, url.scheme == "lifelog", url.host == "component",
            let c = URLComponents(url: url, resolvingAgainstBaseURL: false),
            let shown = c.percentEncodedPath.dropFirst().removingPercentEncoding,
            let split = shown.range(of: ": ")
        else { return nil }
        list = String(shown[..<split.lowerBound])
        kind = String(shown[split.upperBound...])
        guard !list.isEmpty, !kind.isEmpty else { return nil }
        let query = { (name: String) in c.queryItems?.first { $0.name == name }?.value }
        state = query("state")
        if let raw = query("layout") {
            guard let layout = Layout(rawValue: raw) else { return nil }
            self.layout = layout
        } else {
            layout = nil
        }
        if let raw = query("props") {
            let data = Data(raw.utf8)
            guard data.count <= Self.maxProps, (try? JSONSerialization.jsonObject(with: data)) != nil else {
                return nil
            }
            props = data
        } else {
            props = nil
        }
    }
}
