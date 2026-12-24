import Foundation

/// A sign-in page this phone can finish: it sends the browser back to a loopback address, carrying one `state`.
public struct SignInPage: Equatable, Sendable {
    /// The page to open.
    public let url: URL
    /// The redirect's own host, `127.0.0.1` or `localhost`.
    public let host: String
    public let port: UInt16
    public let path: String
    public let state: String

    /// Nil: not an https page, or one that doesn't come back to this device (pure).
    public init?(_ string: String) {
        guard let url = URL(string: string), url.scheme == "https",
            let items = URLComponents(url: url, resolvingAgainstBaseURL: false)?.queryItems
        else { return nil }
        let redirects = items.filter { $0.name == "redirect_uri" }.compactMap(\.value)
        let states = items.filter { $0.name == "state" }.compactMap(\.value)
        guard redirects.count == 1, states.count == 1, let state = states.first, !state.isEmpty,
            let redirect = redirects.first.flatMap(URLComponents.init(string:)), redirect.scheme == "http",
            let host = redirect.host, ["127.0.0.1", "localhost"].contains(host),
            let port = redirect.port.flatMap(UInt16.init(exactly:)), port > 0,
            redirect.user == nil, redirect.password == nil, redirect.query == nil, redirect.fragment == nil
        else { return nil }
        (self.url, self.host, self.port, self.state) = (url, host, port, state)
        path = redirect.path
    }

    /// The whole redirect URL one request line carries, when it ends exactly this sign-in: a GET of its path, its
    /// `state`, and one code or one refusal (pure).
    func callback(requestLine: String) -> String? {
        let parts = requestLine.split(separator: " ")
        guard parts.count == 3, parts[0] == "GET", parts[1].hasPrefix("/") else { return nil }
        let callback = "http://\(host):\(port)\(parts[1])"
        guard let asked = URLComponents(string: callback), asked.path == path, asked.fragment == nil else { return nil }
        let items = asked.queryItems ?? []
        let states = items.filter { $0.name == "state" }.compactMap(\.value)
        let answers = items.filter { $0.name == "code" || $0.name == "error" }
        return states == [state] && answers.count == 1 ? callback : nil
    }
}
