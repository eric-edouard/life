import ActivityKit
import Foundation
import Glance

/// A "Hey Life" ask as a Live Activity: its state is the ask itself (`HeyLifeState`), so the Lock Screen and the
/// Dynamic Island draw only `HeyLifePresentation`, as the thread's bubble does. Started by the app in front or by the
/// Mac's push-to-start, then moved on by both (`HeyLifeLiveActivity`). Its type's name is the push's `attributes-type`:
/// keep them alike (`apps/push-relay/apns-request.ts`).
nonisolated struct HeyLifeActivityAttributes: ActivityAttributes {
    typealias ContentState = HeyLifeState
}
