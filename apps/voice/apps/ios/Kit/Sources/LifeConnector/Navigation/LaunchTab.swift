import Foundation

/// How long away still comes back on the last tab: 5 minutes (an end-to-end run shortens it, `-e2eAwayLimit`).
public let launchTabAwayLimit: TimeInterval = 5 * 60

/// The tab the app opens on: a notification's or link's target's tab, whatever was selected; else Life on a cold
/// launch or after `limit` away; else the last tab.
public func launchTab(
    last: AppTab?, awaySince: Date?, now: Date, target: AppTab?, limit: TimeInterval = launchTabAwayLimit
) -> AppTab {
    if let target { return target }
    guard let last, let awaySince, now.timeIntervalSince(awaySince) < limit else { return .life }
    return last
}
