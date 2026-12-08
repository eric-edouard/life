import Foundation

/// The tab the app comes back on: Life on a cold launch or after 5 minutes away, else the last tab. A notification or
/// link selects its target's tab itself, as it opens it (`TabbedPages.replace`).
public func launchTab(last: AppTab?, awaySince: Date?, now: Date) -> AppTab {
    guard let last, let awaySince, now.timeIntervalSince(awaySince) < 5 * 60 else { return .life }
    return last
}
