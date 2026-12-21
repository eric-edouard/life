import ActivityKit
import Foundation
import Glance

/// A "Hey Life" ask as a Live Activity: its state is the ask itself (`HeyLifeState`), so the Lock Screen and the
/// Dynamic Island draw only `HeyLifePresentation`, as the thread's bubble does. Started and updated by the app alone
/// (`HeyLifeLiveActivity`), never by a push: nothing about it leaves the phone.
nonisolated struct HeyLifeActivityAttributes: ActivityAttributes {
    typealias ContentState = HeyLifeState
}
