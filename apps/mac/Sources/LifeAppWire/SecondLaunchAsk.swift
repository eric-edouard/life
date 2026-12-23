import Foundation

/// What a second launch asks the running Life, sent as JSON.
public struct SecondLaunchAsk: Codable, Equatable, Sendable {
    public let pid: Int32
    /// A person opened it: Life's window shows. A machine's launch shows nothing.
    public let showsLife: Bool
    public let links: [URL]

    public init(pid: Int32, showsLife: Bool, links: [URL]) {
        self.pid = pid
        self.showsLife = showsLife
        self.links = links
    }
}
