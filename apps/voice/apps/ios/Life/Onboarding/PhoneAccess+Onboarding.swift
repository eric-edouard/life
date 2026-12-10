import LifeWire
import Incidents
import LifeUI
import SwiftUI

/// His own answer in the thread: what he tapped, in a bubble at the right edge, its words on the design's tint.

/// The pendant pairing in the thread: its disc, its name and how it is going, live.

extension PhoneAccess {
    /// Its mark: the setup list's 40 pt face and Settings' row icon.
    var symbol: String {
        switch self {
        case .notifications: "bell"
        case .pendant: "circle.circle"
        case .location: "mappin"
        case .microphone: "mic"
        case .health: "heart"
        }
    }
}

/// Lifecycle state of an interactive action pill:
/// - `idle`: standard label pill (primary filled or quiet tint)
/// - `loading`: color shifts into Life working blue, width contracts slightly, spinner appears
/// - `approved`: only after user approval — scales down horizontally into a green checkmark circle

/// Tactile press feedback for pills and compact icon buttons: subtle spring compression under the thumb.

/// Quiet dismiss (`×`) button with a 28 pt visible disc and a full 44 pt tap target aligned flush to card edges.

/// Morphing action pill (`Allow`, `Pair`, `Settings`):
/// transitions smoothly on tap into a colored loading capsule with spinner, then after real approval scales down
/// horizontally into a crisp green checkmark circle.

/// Numbered steps on a tile (the design's `.steps`): what to tap, in order. Each step is Markdown (its **bold**).

/// One choice among a few, as option cards (App v4's `.opt`): a radio, the title, Life's pick on the first, its line.

/// What a row gives him, made up (the design's small examples): a notification, a heard line, a conversation's place, a
/// dictated line, a night and a run.

/// Centered completion view shown inside the inline "Set up your phone" card once all remaining rows are approved.

/// Airy inline setup row (locked Variant A): bare icon, title + full-wrap subtitle, and right-aligned morphing pill.

/// Quiet rounded skip pill inside an expanded inline setup row ("Not now" / "I don't have a pendant").
