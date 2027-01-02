import SwiftUI

/// The prototype's own marks (`docs/design/2026-11-23-chat-first/2026-11-25-app-v4.html`), drawn from its SVG paths on a 24 grid:
/// the one place they live. A mark is stroked in the surrounding foreground style, `weight` as the prototype strokes it.
public struct Glyph: View {
    public enum Mark {
        case bookmark, search, mic, plus, photo, clip, send, close, fold, offline, mac, computer, open, tick, bubble,
            calendar,
            pin, doc,
            person, users, undo, back, arrowDown,
            stop, clock, card, wave, life, bank, speak, full, paintbrush, bell, heart, camera, moon, pulse, play,
            shield, copy, mail,
            settings, pinned, muted, pause, alert, archive, unarchive, reply, forward, share, download, trash, info,
            minus,
            translate,
            playOff, phone, phoneIncoming, phoneOutgoing, phoneMissed, video, more, sparkle, lock, unlock, blankKey,
            faceID, touchID, plane, pendant, pencil, chat, hidden, key, apps, globe,
            wifi, switchModel, compact, sidebar

        fileprivate var path: (d: String, weight: CGFloat) {
            switch self {
            case .bookmark: ("M17 21l-6-4-7 4V5a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v3", 1.8)
            case .search: ("M16.5 16.5 21 21M17 11a6 6 0 1 1-12 0 6 6 0 0 1 12 0Z", 1.8)
            case .mic: ("M12 2a3 3 0 0 0-3 3v7a3 3 0 0 0 6 0V5a3 3 0 0 0-3-3ZM19 10v2a7 7 0 0 1-14 0v-2M12 19v3", 2.0)
            case .plus: ("M12 5v14M5 12h14", 2)
            case .minus: ("M5 12h14", 2)
            case .info: ("M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0ZM12 11v5.5M12 7.5h0", 1.8)
            case .photo:
                (
                    "M5 4h14a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2ZM3 16l5-5 5 5 3-3 5 5M17 8.5a1.5 1.5 0 1 1-3 0 1.5 1.5 0 0 1 3 0Z",
                    1.8
                )
            case .clip:
                ("M20 11.5 12.5 19a5 5 0 0 1-7-7l8-8a3.3 3.3 0 0 1 4.7 4.7l-8 8a1.7 1.7 0 0 1-2.4-2.4l7.2-7.2", 1.8)
            // Lucide's arrow-up (lucide-static 1.89.0), scaled to match + and mic inside the composer disc.
            case .send: ("m5 12 7-7 7 7M12 19V5", 2.2)
            // Lucide's arrow-down (lucide-static 1.89.0), paired with the scroll-to-bottom glass button.
            case .arrowDown: ("M12 5v14m7-7-7 7-7-7", 2.2)
            case .close: ("M6 6l12 12M18 6 6 18", 2)
            case .fold: ("m6 15 6-6 6 6", 2)
            case .offline:
                ("M2 8.5a15 15 0 0 1 20 0M5.5 12a10 10 0 0 1 13 0M9 15.5a5 5 0 0 1 6 0M12 19h0M3 3l18 18", 1.8)
            case .mac, .computer:
                ("M5 4.5h14a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-8a2 2 0 0 1 2-2ZM8 20h8M12 16.5V20", 1.8)
            case .paintbrush: ("M9 14 18 4c2-2 5 0 3 2L11 16M11 16c0 4-4 5-8 5 2-1 2-2 2-4 0-3 2-4 4-3Z", 1.8)
            case .full: ("M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5", 1.8)
            case .speak:
                ("M4 9.5v5h3.5L12 18.5v-13L7.5 9.5zM15.5 9a4 4 0 0 1 0 6M18 6.5a7.5 7.5 0 0 1 0 11", 1.8)
            case .wifi: ("M2.5 9a14 14 0 0 1 19 0M6 12.7a9 9 0 0 1 12 0M9.3 16.3a4 4 0 0 1 5.4 0M12 19.8h0", 2)
            // Lucide's arrow-left-right (opposing arrows for switching models).
            case .switchModel: ("M8 3 4 7l4 4M4 7h16M16 21l4-4-4-4M20 17H4", 1.8)
            // Lucide's minimize-2 (two arrows pointing towards each other for compacting).
            case .compact: ("M14 10 21 3M20 10H14V4M3 21 10 14M4 14H10V20", 1.8)
            case .sidebar: ("M5 3h14a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2ZM9 3v18", 1.8)
            case .open: ("M8 16 16 8M9.5 8H16v6.5", 1.8)
            case .tick: ("m5 12.5 4.5 4.5L19 7.5", 2.2)
            // Lucide's copy, reply, forward and share (lucide-static 1.89.0).
            case .copy:
                (
                    "M10 8H20A2 2 0 0 1 22 10V20A2 2 0 0 1 20 22H10A2 2 0 0 1 8 20V10A2 2 0 0 1 10 8ZM4 16C2.9 16 2 15.1 2 14V4C2 2.9 2.9 2 4 2H14C15.1 2 16 2.9 16 4",
                    1.8
                )
            case .reply: ("M20 18V16A4 4 0 0 0 16 12H4M9 17L4 12 9 7", 1.8)
            case .forward: ("M15 17L20 12 15 7M4 18V16A4 4 0 0 1 8 12H20", 1.8)
            case .share:
                ("M12 2V15M16 6L12 2 8 6M4 12V20A2 2 0 0 0 6 22H18A2 2 0 0 0 20 20V12", 1.8)
            // Lucide's download (lucide-static 1.89.0), share's twin.
            case .download:
                ("M12 15V3M7 10l5 5 5-5M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4", 1.8)
            case .bubble: ("M4 5.5h16v10H9l-5 4z", 1.8)
            // A round bubble: a messaging app beside iMessage's square one.
            case .chat: ("M20.5 11.5a8.5 8.5 0 0 1-12.4 7.6L3.5 20.5l1.4-4.6A8.5 8.5 0 1 1 20.5 11.5Z", 1.8)
            case .mail:
                (
                    "M5.5 5.5h13A2.5 2.5 0 0 1 21 8v8a2.5 2.5 0 0 1-2.5 2.5h-13A2.5 2.5 0 0 1 3 16V8a2.5 2.5 0 0 1 2.5-2.5ZM3.5 7.5l8.5 6 8.5-6",
                    1.8
                )
            case .calendar:
                (
                    "M6.5 5.5h11a2.5 2.5 0 0 1 2.5 2.5v9a2.5 2.5 0 0 1-2.5 2.5h-11A2.5 2.5 0 0 1 4 17V8a2.5 2.5 0 0 1 2.5-2.5ZM4 10h16M8.5 3.5v4M15.5 3.5v4",
                    1.8
                )
            case .pin:
                (
                    "M12 21C12 21 5.5 15 5.5 10a6.5 6.5 0 0 1 13 0c0 5-6.5 11-6.5 11ZM14.3 10a2.3 2.3 0 1 1-4.6 0 2.3 2.3 0 0 1 4.6 0Z",
                    1.8
                )
            case .doc: ("M7 3h7l5 5v13H7zM14 3v5h5", 1.8)
            case .users:
                (
                    "M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2M13 7a4 4 0 1 1-8 0 4 4 0 0 1 8 0ZM22 21v-2a4 4 0 0 0-3-3.87M16 3.13a4 4 0 0 1 0 7.75",
                    1.8
                )
            case .person: ("M15.5 8a3.5 3.5 0 1 1-7 0 3.5 3.5 0 0 1 7 0ZM5 20a7 7 0 0 1 14 0", 1.8)
            case .clock: ("M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0ZM12 7v5l3 2", 1.8)
            case .undo: ("M9 14 4 9l5-5M4 9h10.5a5.5 5.5 0 0 1 0 11H11", 2)
            case .back: ("m14.5 5-7 7 7 7", 2.2)
            case .stop: ("M8 5h8a3 3 0 0 1 3 3v8a3 3 0 0 1-3 3H8a3 3 0 0 1-3-3V8a3 3 0 0 1 3-3Z", 0)
            case .card:
                (
                    "M5.5 5.5h13A2.5 2.5 0 0 1 21 8v8a2.5 2.5 0 0 1-2.5 2.5h-13A2.5 2.5 0 0 1 3 16V8a2.5 2.5 0 0 1 2.5-2.5ZM3 10h18M7 15h4",
                    1.8
                )
            case .bank: ("M3 10 12 4l9 6M5 10v8M9.5 10v8M14.5 10v8M19 10v8M3 20h18", 1.8)
            case .wave: ("M4 10v4M8 7v10M12 4v16M16 8v8M20 11v2", 1.8)
            case .bell: ("M18 8a6 6 0 0 0-12 0c0 7-3 9-3 9h18c0 0-3-2-3-9M13.7 21a2 2 0 0 1-3.4 0", 1.8)
            case .heart:
                (
                    "M12 20.5C7 17 4.5 13.5 4.5 10.3A4.3 4.3 0 0 1 12 7.5a4.3 4.3 0 0 1 7.5 2.8c0 3.2-2.5 6.7-7.5 10.2Z",
                    1.8
                )
            case .camera:
                (
                    "M4 8.5h3l1.5-2h7l1.5 2h3a2 2 0 0 1 2 2v7a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2v-7a2 2 0 0 1 2-2ZM15.5 14a3.5 3.5 0 1 1-7 0 3.5 3.5 0 0 1 7 0Z",
                    1.8
                )
            case .moon: ("M20.5 14.5A8.5 8.5 0 0 1 9.5 3.5a8.5 8.5 0 1 0 11 11Z", 1.8)
            case .pulse: ("M3 12h4l2.5-6 4 12 2.5-6H21", 1.8)
            case .pinned: ("M9 3.5h6M10 3.5v5.5L7 13h10l-3-4V3.5M12 13v7.5", 1.8)
            case .muted: ("M18 8a6 6 0 0 0-12 0c0 7-3 9-3 9h18c0 0-3-2-3-9M13.7 21a2 2 0 0 1-3.4 0M3.5 3.5l17 17", 1.8)
            case .pause: ("M8.5 5.5v13M15.5 5.5v13", 2.4)
            case .alert: ("M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0ZM12 7.5v5M12 16.4v0.2", 1.8)
            case .play: ("M8 6.5 18 12 8 17.5Z", 1.8)
            case .playOff: ("M8 6.5 18 12 8 17.5ZM4 4l16 16", 1.8)
            case .phone:
                ("M8.5 2.5h7a2 2 0 0 1 2 2v15a2 2 0 0 1-2 2h-7a2 2 0 0 1-2-2v-15a2 2 0 0 1 2-2ZM10.5 18.5h3", 1.8)
            // Lucide's phone-incoming, phone-outgoing, phone-missed and video (lucide-static 1.89.0).
            case .phoneIncoming:
                (
                    "M16 2v6h6m0-6-6 6M13.832 16.568a1 1 0 0 0 1.213-.303l.355-.465A2 2 0 0 1 17 15h3a2 2 0 0 1 2 2v3a2 2 0 0 1-2 2A18 18 0 0 1 2 4a2 2 0 0 1 2-2h3a2 2 0 0 1 2 2v3a2 2 0 0 1-.8 1.6l-.468.351a1 1 0 0 0-.292 1.233 14 14 0 0 0 6.392 6.384",
                    1.8
                )
            case .phoneOutgoing:
                (
                    "m16 8 6-6M22 8V2h-6M13.832 16.568a1 1 0 0 0 1.213-.303l.355-.465A2 2 0 0 1 17 15h3a2 2 0 0 1 2 2v3a2 2 0 0 1-2 2A18 18 0 0 1 2 4a2 2 0 0 1 2-2h3a2 2 0 0 1 2 2v3a2 2 0 0 1-.8 1.6l-.468.351a1 1 0 0 0-.292 1.233 14 14 0 0 0 6.392 6.384",
                    1.8
                )
            case .phoneMissed:
                (
                    "m16 2 6 6m0-6-6 6M13.832 16.568a1 1 0 0 0 1.213-.303l.355-.465A2 2 0 0 1 17 15h3a2 2 0 0 1 2 2v3a2 2 0 0 1-2 2A18 18 0 0 1 2 4a2 2 0 0 1 2-2h3a2 2 0 0 1 2 2v3a2 2 0 0 1-.8 1.6l-.468.351a1 1 0 0 0-.292 1.233 14 14 0 0 0 6.392 6.384",
                    1.8
                )
            case .video:
                (
                    "m16 13 5.223 3.482a.5.5 0 0 0 .777-.416V7.87a.5.5 0 0 0-.752-.432L16 10.5M4 6h10a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2Z",
                    1.8
                )
            case .more: ("M5.5 12h0M12 12h0M18.5 12h0", 3)
            case .lock:
                (
                    "M6.5 11h11a2 2 0 0 1 2 2v6a2 2 0 0 1-2 2h-11a2 2 0 0 1-2-2v-6a2 2 0 0 1 2-2ZM8 11V7a4 4 0 0 1 8 0v4",
                    1.8
                )
            case .pendant: ("M17 15.5a5 5 0 1 1-10 0 5 5 0 0 1 10 0ZM6 3l3.5 8M18 3l-3.5 8", 1.8)
            case .plane: ("M21 4 3 11.5l6.5 2.5L15 20.5 21 4ZM9.5 14 21 4M9.5 14v6l3-3", 1.8)
            case .unlock:
                (
                    "M6.5 11h11a2 2 0 0 1 2 2v6a2 2 0 0 1-2 2h-11a2 2 0 0 1-2-2v-6a2 2 0 0 1 2-2ZM8 11V7a4 4 0 0 1 7.8-1.2",
                    1.8
                )
            case .blankKey: ("M10.5 12a3.5 3.5 0 1 1-7 0 3.5 3.5 0 0 1 7 0ZM10.5 12H21", 1.8)
            case .faceID:
                (
                    "M4 8V6a2 2 0 0 1 2-2h2M16 4h2a2 2 0 0 1 2 2v2M20 16v2a2 2 0 0 1-2 2h-2M8 20H6a2 2 0 0 1-2-2v-2M9 9.5V11M15 9.5V11M9 15q3 2.2 6 0",
                    1.8
                )
            // Lucide's fingerprint-pattern (lucide-static 1.89.0).
            case .touchID:
                (
                    "M12 10a2 2 0 0 0-2 2c0 1.02-.1 2.51-.26 4M14 13.12c0 2.38 0 6.38-1 8.88M17.29 21.02c.12-.6.43-2.3.5-3.02M2 12a10 10 0 0 1 18-6M2 16h.01M21.8 16c.2-2 .131-5.354 0-6M5 19.5C5.5 18 6 15 6 12a6 6 0 0 1 .34-2M8.65 22c.21-.66.45-1.32.57-2M9 6.8a6 6 0 0 1 9 5.2v2",
                    1.8
                )
            case .sparkle: ("M12 2Q13 11 22 12Q13 13 12 22Q11 13 2 12Q11 11 12 2Z", 1.8)
            // Lucide's pencil (lucide-static 1.89.0).
            case .pencil:
                (
                    "M21.174 6.812a1 1 0 0 0-3.986-3.987L3.842 16.174a2 2 0 0 0-.5.83l-1.321 4.352a.5.5 0 0 0 .623.622l4.353-1.32a2 2 0 0 0 .83-.497ZM15 5l4 4",
                    1.8
                )
            // Lucide's languages.
            case .translate: ("m5 8 6 6M4 14l6-6 2-3M2 5h12M7 2h1M22 22l-5-10-5 10M14 18h6", 1.8)
            case .archive:
                ("M3.5 4.5h17v4h-17zM5 8.5V18a1.5 1.5 0 0 0 1.5 1.5h11A1.5 1.5 0 0 0 19 18V8.5M10 12.5h4", 1.8)
            case .unarchive:
                (
                    "M3.5 4.5h17v4h-17zM5 8.5V18a1.5 1.5 0 0 0 1.5 1.5h11A1.5 1.5 0 0 0 19 18V8.5M12 17v-5.5M9.5 14l2.5-2.5 2.5 2.5",
                    1.8
                )
            case .trash:
                (
                    "M4 6.5h16M9.5 6.5V4h5v2.5M6 6.5l1 12.5A1.5 1.5 0 0 0 8.5 20.5h7A1.5 1.5 0 0 0 17 19l1-12.5M10 10.5v6M14 10.5v6",
                    1.8
                )
            // An eye struck through: kept out of what he sees.
            case .key:
                ("M3.5 12a3.5 3.5 0 1 0 7 0 3.5 3.5 0 1 0-7 0M10.5 12H21v4M17 12v3", 1.8)
            // Lucide's globe (signed-in sites).
            case .globe:
                ("M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0ZM12 3a14 14 0 0 0 0 18 14 14 0 0 0 0-18M3 12h18", 1.8)
            // Lucide's layout-grid (connected apps).
            case .apps:
                (
                    "M5 3h4a2 2 0 0 1 2 2v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2ZM15 3h4a2 2 0 0 1 2 2v4a2 2 0 0 1-2 2h-4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2ZM5 13h4a2 2 0 0 1 2 2v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4a2 2 0 0 1 2-2ZM15 13h4a2 2 0 0 1 2 2v4a2 2 0 0 1-2 2h-4a2 2 0 0 1-2-2v-4a2 2 0 0 1 2-2Z",
                    1.8
                )
            case .hidden:
                (
                    "M4 4l16 16M9.5 5.8A9.8 9.8 0 0 1 12 5.5c5 0 8.5 4 9.5 6.5a12 12 0 0 1-2.8 3.9M6 7.7A12.5 12.5 0 0 0 2.5 12c1 2.5 4.5 6.5 9.5 6.5 1.5 0 2.9-.4 4.1-.9",
                    1.8
                )
            case .shield: ("M12 3 5 6v6c0 4.5 3 7.5 7 9 4-1.5 7-4.5 7-9V6Z", 1.8)
            // Lucide's 6-tooth rounded settings gear (lucide-static 1.89.0).
            case .settings:
                (
                    "M9.671 4.136a2.34 2.34 0 0 1 4.659 0 2.34 2.34 0 0 0 3.319 1.915 2.34 2.34 0 0 1 2.33 4.033 2.34 2.34 0 0 0 0 3.831 2.34 2.34 0 0 1-2.33 4.033 2.34 2.34 0 0 0-3.319 1.915 2.34 2.34 0 0 1-4.659 0 2.34 2.34 0 0 0-3.32-1.915 2.34 2.34 0 0 1-2.33-4.033 2.34 2.34 0 0 0 0-3.831A2.34 2.34 0 0 1 6.35 6.051a2.34 2.34 0 0 0 3.319-1.915ZM15 12a3 3 0 1 1-6 0 3 3 0 0 1 6 0Z",
                    1.8
                )
            // Life's own mark, filled: the generated one (`LifeLMark`, `scripts/gen/draw-life-l.ts`).
            case .life: (LifeLMark.path, 0)
            }
        }
    }

    public let mark: Mark
    public var size: CGFloat = 18

    public init(_ mark: Mark, size: CGFloat = 18) { (self.mark, self.size) = (mark, size) }

    public var body: some View {
        let (d, weight) = mark.path
        let shape = SVGPath(d)
        Group {
            if weight == 0 {
                shape.fill()
            } else {
                shape.stroke(style: StrokeStyle(lineWidth: weight * size / 24, lineCap: .round, lineJoin: .round))
            }
        }
        .frame(width: size, height: size).accessibilityHidden(true)
    }
}

extension Glyph {
    /// The mark as an image, for a system menu's row or inside a line of text (which draw only images): tinted like the
    /// text around it. `crop` keeps only the middle of its box (a mark drawn small inside its 24 grid, like `.open`), so a
    /// line of text keeps its height.
    @MainActor public static func image(_ mark: Mark, size: CGFloat = 22, crop: CGFloat? = nil) -> Image {
        Image(uiImage: uiImage(mark, size: size, crop: crop))
    }

    @preconcurrency
    @MainActor public static func uiImage(_ mark: Mark, size: CGFloat = 22, crop: CGFloat? = nil) -> UIImage {
        let key = ImageKey(mark: mark, size: size, crop: crop)
        if let drawn = images[key] { return drawn }
        let renderer = ImageRenderer(
            content: Glyph(mark, size: size).frame(width: crop ?? size, height: crop ?? size).foregroundStyle(.black))
        renderer.scale = 3
        guard let image = renderer.uiImage else { return UIImage() }
        let drawn = image.withRenderingMode(.alwaysTemplate)
        images[key] = drawn
        return drawn
    }

    /// Each mark drawn once per size: a menu's body runs on every keystroke of the field it sits in.
    @MainActor private static var images: [ImageKey: UIImage] = [:]
    private struct ImageKey: Hashable {
        let mark: Mark, size: CGFloat, crop: CGFloat?
    }
}

/// An SVG path's `d` on a 24 grid, scaled to the rect it is drawn in: M, L, H, V, C, Q, A and Z, absolute and relative.
nonisolated struct SVGPath: Shape {
    let d: String
    init(_ d: String) { self.d = d }

    func path(in rect: CGRect) -> Path {
        var path = Path()
        var tokens = Self.tokens(d)[...]
        var (point, start) = (CGPoint.zero, CGPoint.zero)
        var command: Character = "M"
        func number() -> CGFloat { CGFloat(Double(tokens.popFirst() ?? "0") ?? 0) }
        while let next = tokens.first {
            if let letter = next.first, letter.isLetter {
                command = letter
                tokens.removeFirst()
                if "zZ".contains(letter) {
                    path.closeSubpath()
                    point = start
                    continue
                }
            }
            let isRelative = command.isLowercase
            let base = isRelative ? point : .zero
            switch command.lowercased() {
            case "m":
                point = CGPoint(x: base.x + number(), y: base.y + number())
                start = point
                path.move(to: point)
                command = isRelative ? "l" : "L"
            case "l":
                point = CGPoint(x: base.x + number(), y: base.y + number())
                path.addLine(to: point)
            case "h":
                point.x = base.x + number()
                path.addLine(to: point)
            case "v":
                point.y = base.y + number()
                path.addLine(to: point)
            case "c":
                let a = CGPoint(x: base.x + number(), y: base.y + number())
                let b = CGPoint(x: base.x + number(), y: base.y + number())
                point = CGPoint(x: base.x + number(), y: base.y + number())
                path.addCurve(to: point, control1: a, control2: b)
            case "q":
                let a = CGPoint(x: base.x + number(), y: base.y + number())
                point = CGPoint(x: base.x + number(), y: base.y + number())
                path.addQuadCurve(to: point, control: a)
            case "a":
                let (rx, ry, turn) = (number(), number(), number())
                let (large, sweep) = (number() != 0, number() != 0)
                let end = CGPoint(x: base.x + number(), y: base.y + number())
                Self.arc(&path, from: point, to: end, radii: (rx, ry), turn: turn, large: large, sweep: sweep)
                point = end
            default: return path
            }
        }
        return path.applying(CGAffineTransform(scaleX: rect.width / 24, y: rect.height / 24))
            .applying(CGAffineTransform(translationX: rect.minX, y: rect.minY))
    }

    /// "m6 14" and "0 0 0-3 3" split into commands and numbers.
    private static func tokens(_ d: String) -> [String] {
        var out: [String] = []
        var number = ""
        func flush() {
            if !number.isEmpty { out.append(number) }
            number = ""
        }
        for c in d {
            if c.isLetter {
                flush()
                out.append(String(c))
            } else if c == "-" {
                flush()
                number = "-"
            } else if c == " " || c == "," {
                flush()
            } else if c == ".", number.contains(".") {
                flush()
                number = "."
            } else {
                number.append(c)
            }
        }
        flush()
        return out
    }

    /// An SVG arc (endpoint form) as cubic curves of at most a quarter turn each (SVG implementation notes, F.6.5).
    private static func arc(
        _ path: inout Path, from p: CGPoint, to q: CGPoint, radii: (CGFloat, CGFloat), turn: CGFloat, large: Bool,
        sweep: Bool
    ) {
        guard p != q, radii.0 != 0, radii.1 != 0 else { path.addLine(to: q); return }
        var (rx, ry) = (abs(radii.0), abs(radii.1))
        let phi = turn * .pi / 180
        let (cosP, sinP) = (cos(phi), sin(phi))
        let (dx, dy) = ((p.x - q.x) / 2, (p.y - q.y) / 2)
        let (x1, y1) = (cosP * dx + sinP * dy, -sinP * dx + cosP * dy)
        let grow = x1 * x1 / (rx * rx) + y1 * y1 / (ry * ry)
        if grow > 1 { (rx, ry) = (rx * grow.squareRoot(), ry * grow.squareRoot()) }
        let top = rx * rx * ry * ry - rx * rx * y1 * y1 - ry * ry * x1 * x1
        let scale = (large == sweep ? -1 : 1) * max(0, top / (rx * rx * y1 * y1 + ry * ry * x1 * x1)).squareRoot()
        let (cx1, cy1) = (scale * rx * y1 / ry, -scale * ry * x1 / rx)
        let (cx, cy) = (cosP * cx1 - sinP * cy1 + (p.x + q.x) / 2, sinP * cx1 + cosP * cy1 + (p.y + q.y) / 2)
        let start = atan2((y1 - cy1) / ry, (x1 - cx1) / rx)
        var sweepBy = atan2((-y1 - cy1) / ry, (-x1 - cx1) / rx) - start
        if sweep, sweepBy < 0 { sweepBy += 2 * .pi } else if !sweep, sweepBy > 0 { sweepBy -= 2 * .pi }
        let pieces = Int((abs(sweepBy) / (.pi / 2)).rounded(.up))
        let step = sweepBy / CGFloat(pieces)
        let k = 4 / 3 * tan(step / 4)
        func at(_ a: CGFloat) -> (CGPoint, CGPoint) {
            let (c, s) = (cos(a), sin(a))
            let point = CGPoint(x: cx + rx * c * cosP - ry * s * sinP, y: cy + rx * c * sinP + ry * s * cosP)
            let slope = CGPoint(x: -rx * s * cosP - ry * c * sinP, y: -rx * s * sinP + ry * c * cosP)
            return (point, slope)
        }
        for i in 0..<pieces {
            let (a, b) = (start + step * CGFloat(i), start + step * CGFloat(i + 1))
            let ((p0, d0), (p1, d1)) = (at(a), at(b))
            path.addCurve(
                to: p1, control1: CGPoint(x: p0.x + k * d0.x, y: p0.y + k * d0.y),
                control2: CGPoint(x: p1.x - k * d1.x, y: p1.y - k * d1.y))
        }
    }
}
