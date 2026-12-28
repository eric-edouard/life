import Foundation

/// Role of this Mac determined live from files under Application Support/Life.
public enum MacRole: Equatable, Sendable {
    case helper, host, parked

    public static func at(_ support: URL) -> Self {
        let files: FileManager = FileManager.default
        if files.fileExists(atPath: support.appending(path: "satellite/config.json").path) { return .helper }
        return files.fileExists(atPath: support.appending(path: "move-parked.json").path) ? .parked : .host
    }

    public func start(host: () -> Void, manualUpdates: () -> Void) {
        if self == .host { host() } else { manualUpdates() }
    }
}
