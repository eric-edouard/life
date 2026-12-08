import Foundation

/// The tab the app opens on: a notification's or link's target's tab, whatever was selected; else Life on a cold
/// launch or after 5 minutes away; else the last tab.
public func launchTab(last: AppTab?, awaySince: Date?, now: Date, target: AppTab?) -> AppTab {
    if let target { return target }
    guard let last, let awaySince, now.timeIntervalSince(awaySince) < 5 * 60 else { return .life }
    return last
}
