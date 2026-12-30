import ActivityKit
import Foundation
import Glance

extension AppGroup: ActivityKeyDirectory {}

/// Life's Live Activity: what Life is doing about the newest thing he asked. Its content is an authenticated snapshot
/// (`ProtectedActivityContent`), so the Lock Screen and the Dynamic Island draw only `LifeActivityPresentation`. Its type's name
/// is the push's `attributes-type`: keep them alike (`apps/push-relay/apns-request.ts`).
nonisolated struct LifeActivityAttributes: ActivityAttributes {
    typealias ContentState = ProtectedActivityContent<AppGroup>
}
