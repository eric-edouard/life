import SwiftUI

/// Spacing and corner radii from the approved mockups. Use these rather than numbers.
public enum Metrics {
    /// Side margin of a full page (the profile's 20); the thread, its wash and the field use `Spacing.l`, the prototype's 16.
    public static let gutter: CGFloat = 20
    /// Distance below the visible top where the last owner bubble's bottom edge rests while an answer fits:
    /// fits a one-line bubble (~48 pt) plus its top breathing gap (~20 pt). Scales with Dynamic Type.
    public static let sentEndInset: CGFloat = 68
    /// How much lower a last bubble with a reply header rests, so its header shows whole too. Scales with Dynamic Type.
    public static let replyHeaderRoom: CGFloat = 56
    /// The same for "Pendant button pressed" above it: its line and the gap under it.
    public static let pressLineRoom: CGFloat = 28
    /// The same for "From the pendant" under it.
    public static let pendantLineRoom: CGFloat = 20
    /// The same for "Waiting for a connection" and "Don’t send" under it, so the words they are about show too.
    public static let waitingRoom: CGFloat = 76

    /// The state dot beside a status word.
    public static let dot: CGFloat = 9
    /// A count's badge on an icon, at its smallest.
    public static let countBadge: CGFloat = 18
    /// The smallest tap target.
    public static let tapTarget: CGFloat = 44
    /// The system's round bar button on the Duo open and upright; a `tapTarget` in every other pose.
    public static let wideBarButton: CGFloat = 48
    /// A quiet chip's capsule (`QuietChip`), inside its `tapTarget`.
    public static let chip: CGFloat = 32
    /// A round glass filter over the chat list.
    public static let filter: CGFloat = 40
    /// An app's mark in it.
    public static let filterMark: CGFloat = 22
    /// A row of a list (a grouped inset card): the asks, the matters, the people.
    public static let listRow: CGFloat = 60
    /// A round icon disc leading a thread row; a reaction's corner mark; a still pie (small, and in a line); a colour swatch.
    public static let disc: CGFloat = 40
    /// A toast on one line.
    public static let toast: CGFloat = 34
    /// A profile's face.
    public static let profileFace: CGFloat = 96
    /// A way to reach someone on their page: its column, wide enough for an app's name.
    public static let reachButton: CGFloat = 72
    /// An organization's face: its corner's radius as a part of its side (`Face.outline`).
    public static let organizationCorner: CGFloat = 0.29
    public static let reactionMark: CGFloat = 24
    /// The disc that opens an ask on its own.
    public static let askDisc: CGFloat = 48
    /// The disc that dials a card's phone call.
    public static let callDisc: CGFloat = 56
    /// The cancel disc of the armed "Tell Life" bar over the field.
    public static let cancelDisc: CGFloat = 32
    /// A photo or file waiting in the field's tray, and its remove disc.
    nonisolated public static let attachTile: CGFloat = 88
    public static let attachRemove: CGFloat = 24
    public static let pie: CGFloat = 18
    public static let pieSmall: CGFloat = 12
    /// Handed work's pie never reads full while it runs, and the time left never reads under a minute.
    public static let handedPieMost = 0.9
    public static let handedLeastSeconds: TimeInterval = 60
    /// A small mark (the needs-you dot); a rating's tap mark.
    public static let flagDot: CGFloat = 7
    public static let ratingMark: CGFloat = 36
    /// The catalog's phone width.
    public static let phoneWidth: CGFloat = 393
    /// Maximum single-column width for cards on folded and open-portrait Duo (SHARED-RULES §9).
    public static let cardReadingWidth: CGFloat = 560
    /// Centered reading column outer width on Mac Catalyst (720 pt text with 20 pt gutters; 728 pt composer with 16 pt insets).
    public static let desktopReadingWidth: CGFloat = 760
    /// Minimum container width and height for iPhone Duo open landscape two-pane card split (SHARED-RULES §9).
    public static let duoSplitMinWidth: CGFloat = 680
    public static let duoSplitMinHeight: CGFloat = 450

    /// How faded a thing goes: an outdated row, an answer beside a busy one, a draft redrafted past.
    public enum Opacity {
        public static let faded = 0.4
        public static let dim = 0.5
        public static let earlier = 0.35
        /// The page colour over a chat whose message he lifted: its other messages just show through.
        public static let pageDim = 0.55
        /// The composers' placeholder in light: darker than `pending`, still lighter than typed words (owner,
        /// 17 Dec 2026: "75 OK").
        public static let promptLight = 0.75
        /// A key's round well in the composer (the +, the resting mic, an unlit Send), as Claude's composer draws them
        /// (owner, 18 Dec 2026).
        public static let well = 0.08
        /// The page colour laid into the bars' glass (`Glass.bar`), so it reads a touch lighter than the page without
        /// going grey (owner, 18 Dec 2026).
        public static let barTint = 0.18
        /// The page's colour under the composer's glass while a conversation's words are read on it (`ComposerGlass`).
        public static let underWords = 0.85
        /// The ink in a call button's glass: strong enough to be the thing to press, short of the full ink that hides
        /// the glass.
        public static let callTint = 0.75
        /// A chat bubble that did not go, still in its place.
        public static let notSent = 0.7
        /// A bubble of his on its way, until it went.
        public static let pending = 0.6
        /// A draft's fill before it is sent, and the open-the-app link's.
        public static let wash = 0.14
        /// A lit state dot at the dimmest point of its breath.
        public static let breathDim: CGFloat = 0.45
    }

    /// Drop shadows beside marks and dots.
    public enum Shadow {
        /// A live state dot's shadow radius.
        public static let stateDot: CGFloat = 4
    }

    /// Life's questions in the thread (`QuestionsBlock`).
    public enum Question {
        /// An answer's circle or square, at his default text size, and its ring.
        public static let mark: CGFloat = 24
        public static let ring: CGFloat = 2
        /// A square's corner and the tick inside, as parts of the mark's side.
        public static let squareCorner: CGFloat = 0.29
        public static let tick: CGFloat = 0.62
        /// A name's column on the answered lines, so their answers align.
        public static let name: CGFloat = 76
        /// How far an answered line's tick sits under its words' baseline, as a part of its height.
        public static let tickDrop: CGFloat = 0.12
        /// An answer under his finger.
        public static let pressed: CGFloat = 0.98
    }

    /// Stroke widths and quote rules.
    public enum Stroke {
        /// A draft quote's leading rule width.
        public static let quoteBar: CGFloat = 3
        /// The live QR reticle while the camera runs.
        public static let reticleLive: CGFloat = 2
        /// The idle QR reticle before camera access.
        public static let reticleIdle: CGFloat = 1.6
    }

    /// Messaging's sizes: a chat row's face and its network badge, a group's stacked faces, the chat page's head, a
    /// sticker, a photo's longest side.
    public enum Chat {
        public static let rowFace: CGFloat = 52
        public static let badge: CGFloat = 16
        /// How much of the next network's badge each one covers.
        public static let badgeOverlap: CGFloat = 5
        public static let stackedFace: CGFloat = 20
        public static let headFace: CGFloat = 28
        /// A lifted message's menu.
        public static let focusMenu: CGFloat = 250
        public static let sticker: CGFloat = 120
        public static let thumb: CGFloat = 260
        /// A video tile's play mark.
        public static let playDisc: CGFloat = 32
        /// How many faces a group shows before "+N".
        public static let facesShown = 3
    }

    /// The Search tab: a chip's height, and the glyph of a line that is no result.
    public enum Search {
        public static let chip: CGFloat = 36
        public static let lineGlyph: CGFloat = 20
        /// How wide a sentence stands in the middle of an empty page.
        public static let sentence: CGFloat = 280
    }

    /// The Pendant sheet's indicator size.
    public enum Tile {
        public static let light: CGFloat = 84
    }

    /// Corner radii (docs/brand.md, Shape): a button is a full pill, the other three are these.
    public enum Radius {
        /// A small control, a quote inside a draft, a thumbnail, a field.
        public static let control: CGFloat = 12
        /// A block in the thread: an option card, a box, a settings block, a draft, a row group.
        public static let block: CGFloat = 18
        /// A sheet, a panel, the floating player.
        public static let sheet: CGFloat = 22
        /// A floating capsule pill concentric with a 36 pt button at 8 pt inset (18 + 8 = 26).
        public static let pill: CGFloat = 26
    }

    /// Space between and inside elements: the 4-point grid and its optical insets.
    public enum Spacing {
        /// No gap between adjoining surfaces.
        public static let zero: CGFloat = 0
        /// One-point separation or optical adjustment.
        public static let hairlineGap: CGFloat = 1
        /// A half-step optical inset.
        public static let optical: CGFloat = 2
        /// The inset beside a quote’s leading rule.
        public static let tight: CGFloat = 3
        public static let xs: CGFloat = 4
        /// A compact badge or chip inset.
        public static let compact: CGFloat = 6
        public static let s: CGFloat = 8
        /// Vertical room inside a flat row.
        public static let row: CGFloat = 10
        nonisolated public static let m: CGFloat = 12
        /// Content inset inside a small card.
        public static let content: CGFloat = 14
        nonisolated public static let l: CGFloat = 16
        public static let xl: CGFloat = 24
        public static let xxl: CGFloat = 48
    }

    /// A payment code's QR.
    public static let payCode: CGFloat = 168
    /// The room of "Move to a new phone"'s picture: its code is long, and is scanned from another phone.
    public static let newPhoneCode: CGFloat = 264
    /// The Watch remote's buttons, at their smallest.
    public static let watchButton: CGFloat = 54
    /// The dictation waveform.
    public static let waveform: CGFloat = 26

    /// Onboarding's progress capsules.
    public enum Progress {
        /// A capsule's height.
        public static let height: CGFloat = 5
        /// A step's width.
        public static let width: CGFloat = 6
        /// The current step's width.
        public static let currentWidth: CGFloat = 18
    }

    /// The boxes the catalog frames whole-screen samples in.
    public enum CatalogFrame {
        /// A toolbar item's box.
        public static let toolbar: CGFloat = 96
        /// The ambient glow's box.
        public static let glow: CGFloat = 120
        /// The launch splash's box.
        public static let splash: CGFloat = 140
        /// A sheet header's box.
        public static let sheet: CGFloat = 180
        /// A focused page's box.
        public static let page: CGFloat = 200
    }

    /// The dot before a matter’s current step.
    public static let stepDot: CGFloat = 5

    /// The most lines a quoted message or reply preview shows at accessibility sizes.
    public static let messagePreviewLines: Int = 3
    /// A settings row outside a grouped list: one line or two, at least this tall.
    public static let settingsRow: CGFloat = 52

    /// Settings' pages and what they draw.
    public enum Settings {
        /// The rule under a word Life spells right.
        public static let spelledRule: CGFloat = 72
        /// A chat as three strokes of a picture: its name, its words, and their height.
        public static let listedName: CGFloat = 150
        public static let listedWords: CGFloat = 94
        public static let listedLine: CGFloat = 9
        /// A pendant light as a picture: the light, in its sunken faceplate.
        public static let lampDot: CGFloat = 10
        public static let lampPlate: CGFloat = 30
        /// A part of the computer drawn over its percent (`ComputerLoadParts`), its drawing this high.
        public static let loadPart: CGFloat = 72
        /// The one choice inside its glass track.
        public static let choice: CGFloat = 48
        /// About one letter of its label, and the track's room on the narrowest phone.
        public static let choiceLetter: CGFloat = 7.9
        public static let choiceRoom: CGFloat = 320
        public static let row: CGFloat = 58
        /// The field for his own words: three lines.
        public static let words: CGFloat = 90
        /// "Ask for any change".
        public static let askPill: CGFloat = 54
        /// The first screen's row of things, and each one's height or width in it.
        public static let scene: CGFloat = 176
        public static let pendant: CGFloat = 146
        public static let handset: CGFloat = 122
        public static let laptop: CGFloat = 136
        /// An area's tile and the picture in it.
        public static let tile: CGFloat = 158
        nonisolated public static let tilePicture: CGFloat = 78
        public static let tileRadius: CGFloat = 26
        public static let tileMark: CGFloat = 12
        /// The lock screen: its frame, its screen's corner, its notch, a notification and Life's mark in it.
        public static let lockScreen: CGFloat = 332
        public static let lockFrame: CGFloat = 8
        public static let lockRadius: CGFloat = 46
        public static let lockScreenRadius: CGFloat = 38
        public static let notchWidth: CGFloat = 74
        public static let notchHeight: CGFloat = 16
        public static let lockTop: CGFloat = 34
        public static let banner: CGFloat = 38
        public static let bannerRadius: CGFloat = 13
        public static let bannerMark: CGFloat = 24
        public static let bannerMarkRadius: CGFloat = 7
        /// A task's bar, on its page and in the tile.
        public static let bar: CGFloat = 14
        public static let tileBar: CGFloat = 18
        /// An AI account's bar, on its page and in the tile.
        public static let usageBar: CGFloat = 16
        public static let usageTileBar: CGFloat = 14
        public static let usageWindowBar: CGFloat = 12
        /// The mark of an even pace across it, and the gap on each side.
        public static let paceMark: CGFloat = 3
        public static let paceGap: CGFloat = 2
        /// How strong the stretch from what is left to that mark is, when he is ahead.
        public static let paceTint = 0.32
        /// A product's mark on its own, beside a name.
        public static let nameMark: CGFloat = 20
        /// The closed eye on a hidden source's tile, on the map and in the grid.
        public static let hiddenBadge: CGFloat = 18
        public static let hiddenBadgeLarge: CGFloat = 24
        /// A month's bars, and one bar.
        public static let monthBars: CGFloat = 96
        public static let monthBar: CGFloat = 20
        /// The month's spending under its limit.
        public static let spending: CGFloat = 150
        /// A typed amount beside its name.
        public static let amount: CGFloat = 176
        /// Where an example's words go: the AI's mark, and the words beside it.
        public static let flowMark: CGFloat = 72
        public static let flowWords: CGFloat = 112
        /// The broken link between two things.
        public static let link: CGFloat = 96
        public static let linkHeight: CGFloat = 10
        public static let linkEnd: CGFloat = 34
        public static let chain: CGFloat = 150
        public static let linkedLaptop: CGFloat = 96
        public static let linkedThing: CGFloat = 84
        /// What he shares: a source's tile and its column, a source and the computer on the map, the lines in and out.
        public static let sourceIcon: CGFloat = 58
        public static let sourceTile: CGFloat = 76
        /// A product's tile in a row.
        public static let rowTile: CGFloat = 32
        public static let mapIcon: CGFloat = 34
        public static let mapDisc: CGFloat = 52
        public static let mapLaptop: CGFloat = 190
        public static let mapInflow: CGFloat = 56
        public static let mapOutflow: CGFloat = 90
        /// A line in, and the widest a recipient's words go under its disc when two rows share the map.
        public static let mapLine: CGFloat = 2.5
        public static let mapName: CGFloat = 108
        /// Computer's page: the laptop at its widest and the room beside it, its round keys, the sleep sheet's laptop and the day in 24 bars.
        public static let computer: CGFloat = 400
        public static let computerSide: CGFloat = 26
        public static let roundKey: CGFloat = 62
        /// The column of round keys beside the computer still.
        public static let roundKeyColumn: CGFloat = 92
        /// A round key's line of what is missing.
        public static let roundKeyNote: CGFloat = 136
        public static let sleepLaptop: CGFloat = 150
        /// The widest a line of words goes under a sheet's title in Unlock's drawing.
        public static let unlockWords: CGFloat = 260
        public static let hours: CGFloat = 108
        /// The pendant and the phone on their own pages, and where speech goes at its widest.
        public static let pendantOnPage: CGFloat = 276
        /// Over its state on the Pendant page: large, with the state and its control still on the first screen.
        public static let pendantOnStatus: CGFloat = 196
        public static let phoneOnPage: CGFloat = 230
        public static let speech: CGFloat = 420
        /// The "!" of what needs him: on its card, and on the thing it is about.
        public static let alertMark: CGFloat = 34
        public static let alertBadge: CGFloat = 24
        /// "Finish your setup"'s ring on its card, what waits behind the first one, and the list it opens.
        public static let setupRing: CGFloat = 76
        public static let waiting: CGFloat = 56
        public static let waitingTile: CGFloat = 34
        public static let waitingOverlap: CGFloat = 9
        public static let waitingCut: CGFloat = 3
        public static let waitingRow: CGFloat = 72
        public static let waitingIcon: CGFloat = 40
        /// A notification to rewrite on the lock screen, Life's mark in it and a field's corner; the fade at a picture's foot.
        public static let noticeRadius: CGFloat = 18
        public static let noticeMark: CGFloat = 28
        public static let noticeMarkRadius: CGFloat = 8
        public static let noticeField: CGFloat = 9
        public static let phoneFade: CGFloat = 26
        /// The other person's phone, and an app under it: its tile, its column and that column's corner.
        public static let theirPhone: CGFloat = 248
        public static let receiptTile: CGFloat = 38
        public static let receiptColumn: CGFloat = 46
        public static let receiptColumnMost: CGFloat = 64
        public static let receiptColumnRadius: CGFloat = 16
        /// A named place: a tile's least height, and its picture's width on a tile as wide as two.
        nonisolated public static let placeTile: CGFloat = 178
        nonisolated public static let placePictureWide: CGFloat = 132
        /// A product's mark in a place's picture, and the ring around an agent's or an empty one.
        public static let placeMark: CGFloat = 40
        public static let placeRing: CGFloat = 3
        /// Inside a tile, from what width its picture sits beside its words: over half the Duo's column, under a phone's.
        nonisolated public static let placeTileWide: CGFloat = 240
        /// "Changed by you": one setting.
        public static let changedRow: CGFloat = 84
        /// "Try again": the phone, the link and the computer, and how thick the link is.
        public static let reachHandset: CGFloat = 104
        public static let reachLink: CGFloat = 64
        public static let reachLaptop: CGFloat = 132
        public static let reachLine: CGFloat = 6
        /// Computer setup: the ring of its steps, one tick, a step left to do, and a done one.
        public static let stepsRing: CGFloat = 176
        public static let stepTick = CGSize(width: 8, height: 26)
        public static let stepLeft: CGFloat = 80
        public static let stepButton: CGFloat = 84
        public static let stepDoneMark: CGFloat = 16
        /// Updates: the computer, the phone, and the room both stand in.
        public static let updateLaptop: CGFloat = 120
        public static let updateHandset: CGFloat = 82
        public static let updatePicture: CGFloat = 92
        /// "Finish at your computer": its laptop, the Life window drawn on it before it is scaled to the laptop's own
        /// size, a step's mark and its column.
        public static let finishLaptop: CGFloat = 276
        public static let finishWindow = CGSize(width: 278, height: 192)
        public static let finishDot: CGFloat = 5
        /// Life's L at the head of Windows' setup page.
        public static let finishMark: CGFloat = 20
        public static let stepMark: CGFloat = 22
        public static let stepColumn: CGFloat = 28
        /// The pendant's sheets and stages: a full one's ring of storage, the lamp while pairing and in the light guide,
        /// a light in the guide's grid with its cell and corner, and a voice sample's rays with the bar under its words.
        public static let syncRing: CGFloat = 220
        public static let pairLamp: CGFloat = 220
        public static let guideLamp: CGFloat = 178
        public static let guideLight = CGSize(width: 56, height: 34)
        public static let guideCell: CGFloat = 84
        public static let guideCellRadius: CGFloat = 18
        public static let sampleRays: CGFloat = 194
        public static let sampleBar: CGFloat = 180
        public static let sampleBarHeight: CGFloat = 4
        /// The sound beside the word Life spells for it.
        public static let wordWave = CGSize(width: 116, height: 40)
        /// Signing in to a messaging app: its tile, Life's disc and the line between them; a network's tile in the list
        /// and in "Add another"; the chain on Diagnostics; a missing permission's dashes; the text sample.
        public static let signInDisc: CGFloat = 72
        public static let signInLink: CGFloat = 64
        public static let signInLinkHeight: CGFloat = 6
        public static let networkTile: CGFloat = 52
        public static let networkRow: CGFloat = 76
        public static let networkAdd: CGFloat = 56
        public static let chainThing: CGFloat = 96
        public static let chainLaptop: CGFloat = 118
        public static let chainLink: CGFloat = 34
        public static let missingRing: CGFloat = 2
        public static let textSample: CGFloat = 336
        public static let sliderName: CGFloat = 92
        public static let sliderValue: CGFloat = 48
        /// A limit he drags, on its page and in its sheet, and the handle cut out of it, short of its end.
        public static let dragBar: CGFloat = 44
        public static let dragBarInSheet: CGFloat = 52
        public static let dragHandle: CGFloat = 5
        public static let dragHandleInset: CGFloat = 13
        /// An account's mark on the tile that picks it.
        public static let accountChoiceMark: CGFloat = 40
        /// From a used-up AI to its backup; an AI in a small room; an AI on Accounts and models' tiles; one agent.
        public static let relayLine: CGFloat = 64
        public static let roomMark: CGFloat = 36
        public static let aiPlaceMark: CGFloat = 32
        public static let agentRow: CGFloat = 96
        /// Privacy and you: what he connects and the line to Life, a source's line, his name, the bar of how far back
        /// and its handle, a quote's rule, and the locked logins.
        /// Two people and the line between their Lives: a face, the picture at its widest, the line, his phone in it, a card on that phone.
        public static let lifeFace: CGFloat = 74
        public static let lifePicture: CGFloat = 350
        public static let lifeLine: CGFloat = 10
        public static let lifePhone = CGSize(width: 48, height: 78)
        public static let lifePhoneRadius: CGFloat = 11
        public static let lifeCard = CGSize(width: 30, height: 12)
        public static let lifeCardRadius: CGFloat = 4
        /// Where the phone goes, and how small it is, once Life answers by itself.
        public static let lifePhoneDrop: CGFloat = 50
        public static let lifePhoneAside: CGFloat = 0.54
        public static let lifeDot: CGFloat = 14
        /// A connected Life's face in its row, and beside its line in the thread.
        public static let lifeRowFace: CGFloat = 52
        public static let lifeLineFace: CGFloat = 28
        /// An invite's square to scan.
        public static let lifeCode: CGFloat = 232
        public static let connectDisc: CGFloat = 72
        public static let connectLine: CGFloat = 64
        public static let connectLineHeight: CGFloat = 6
        public static let sourceLine: CGFloat = 92
        public static let sourceLineHeight: CGFloat = 5
        public static let sourceMark: CGFloat = 68
        public static let historyBar: CGFloat = 52
        public static let historyHandle: CGFloat = 5
        public static let quoteRule: CGFloat = 3
        public static let loginPlates: CGFloat = 260
        public static let loginPlateLine: CGFloat = 9
        /// Redesigned Settings pages: AI account tile, to-do choice mark, goal number column, connection/backup/pair drawings.
        public static let accountLogo: CGFloat = 48
        public static let accountLogoRadius: CGFloat = 14
        public static let todoChoiceMark: CGFloat = 44
        public static let todoChoiceTop: CGFloat = 26
        public static let goalNumber: CGFloat = 24
        public static let connectionPicture: CGFloat = 124
        public static let pairPicture: CGFloat = 150
    }

    /// The Home Screen widget's.
    public enum HomeWidget {
        /// The face in medium and large, and its app's badge; small takes a chat row's (`Chat.rowFace`).
        public static let face: CGFloat = 64
        public static let badge: CGFloat = 20
        /// What fills a face's disc when it is no person: its share of the disc.
        public static let markShare: CGFloat = 0.5
        /// Life's L where nothing waits.
        public static let mark: CGFloat = 22
        public static let pill: CGFloat = 34
        /// The microphone in "Ask Life".
        public static let mic: CGFloat = 34
        public static let micGlyph: CGFloat = 17
        public static let row: CGFloat = 42
        public static let rowFace: CGFloat = 28
        /// The pixels a face's picture is decoded to: the largest face on a 3x screen.
        nonisolated public static let picturePixels = 192
        /// How wide the minutes to an event may go, by size: "60 min" fits and "1 minute" does not, so iOS never
        /// spells the unit out nor cuts it to "m".
        public static let minutesSmall: CGFloat = 120
        public static let minutes: CGFloat = 180
        public static let minutesLarge: CGFloat = 270
        /// Line heights, as a share of the type size: a title's lines, and the minutes alone on theirs.
        public static let titleLine: CGFloat = 1.08
        public static let minutesLine: CGFloat = 1
    }

    /// Life's compact tab bar under the field.
    public enum CompactTab {
        /// The pill behind the selected tab, as ChatGPT's app draws it (owner, 23 Dec 2026).
        public static let pill: CGFloat = 66
        public static let pillHeight: CGFloat = 40
        /// The system bar's own pill, which Life's is cut down from.
        public static let systemPill = CGSize(width: 94, height: 54)
        /// The ink in the pill at rest, over the little its glass keeps in motion.
        public static let pillFill = 0.18
        public static let lensFill = 0.08
        /// From one tab's middle to the next: the system bar's own.
        public static let pitch: CGFloat = 86
        /// The system bar around the pills, room for its lens to swell included.
        public static let bar = CGSize(width: 402, height: 62)
        /// A tab icon's size.
        public static let icon: CGFloat = 24
        /// From the field to the pill.
        public static let gap: CGFloat = 16
        /// From the pill to the screen's edge.
        public static let edge: CGFloat = 26
        /// The same on the Duo open upright: as far as the field stands from the sides (the owner, 31 Dec 2026).
        public static let edgeOpen: CGFloat = 16
    }

    /// Onboarding-only sizes from the pairing flow mockups.
    public enum Onboarding {
        /// The QR viewfinder frame.
        public static let viewfinder: CGFloat = 224
        /// A reticle corner arm length.
        nonisolated public static let reticleArm: CGFloat = 24
        /// A reticle corner radius.
        public static let reticleCorner: CGFloat = 12
        /// The reticle shape corner radius.
        nonisolated public static let reticleShapeCorner: CGFloat = 14
        /// The menu-bar instruction chip radius.
        public static let menuBarChipRadius: CGFloat = 6
        /// The menu-bar glyph size.
        public static let menuBarGlyph: CGFloat = 13
        /// Where the ambient glow starts.
        public static let ambientGlowStart: CGFloat = 12
        /// Where the ambient glow ends.
        public static let ambientGlowEnd: CGFloat = 340
        /// An option card's pressed scale.
        public static let optionCardPressScale: CGFloat = 0.98
    }

    /// The phone's setup, a day from its night to its evening.
    public enum Day {
        /// The column on a wide phone, and a page's lead in it.
        public static let column: CGFloat = 480
        public static let lead: CGFloat = 330
        /// The least a page's picture gets, and its foot, so the button stays where it is from page to page.
        public static let picture: CGFloat = 240
        public static let foot: CGFloat = 104
        /// The sun's way on top of a page, and the sun on it.
        public static let trackWidth: CGFloat = 168
        public static let track: CGFloat = 4
        public static let sun: CGFloat = 7
        /// The whole day at the end: its sun, and a moment on it.
        public static let bigSun: CGFloat = 12
        public static let dot: CGFloat = 11
        public static let dotLine: CGFloat = 2.5
        /// A chat app to pick, and its mark.
        public static let app: CGFloat = 76
        public static let appMark: CGFloat = 62
        /// A voice's rays: how wide they stand, one ray, how far out it starts, and the disc they stand around.
        public static let rays: CGFloat = 286
        public static let ray: CGFloat = 4
        public static let rayStart: CGFloat = 67
        public static let key: CGFloat = 96
        /// The same rays, small, under the lines being read.
        public static let smallRays: CGFloat = 120
        public static let lockScreen: CGFloat = 270
        /// An iPhone Settings row's drawing.
        public static let settingsRows: CGFloat = 300
    }

    /// A chat voice note bubble.
    public enum VoiceNote {
        /// The play disc diameter.
        public static let playDisc: CGFloat = 36
    }

    /// The dictation level bars in the microphone disc.
    public enum VoiceMark {
        /// One level bar width.
        public static let bar: CGFloat = 2.6
        /// Divisor for bar spacing from disc size.
        public static let spacingDivisor: CGFloat = 4.8
    }

    /// The dictation microphone control.
    public enum Dictation {
        /// Minimum card disc diameter.
        public static let cardDiscMin: CGFloat = 38
        /// Stop glyph size on the card disc.
        public static let cardStopGlyph: CGFloat = 15
        /// Mic glyph size on the card disc.
        public static let cardMicGlyph: CGFloat = 21
        /// Mic glyph size in the field.
        public static let fieldMicGlyph: CGFloat = 18
        /// Scale while held.
        public static let holdScale: CGFloat = 1.12
    }

    /// Pictures block face sizes.
    public enum Pictures {
        /// The leading face diameter.
        public static let leadFace: CGFloat = 72
        /// A secondary face diameter.
        public static let face: CGFloat = 56
    }

    /// Ask-field attachment tiles.
    public enum Attachment {
        /// Thumbnail size multiplier.
        nonisolated public static let thumbMultiplier: CGFloat = 3
        /// Sent image width multiplier.
        public static let sentImageMultiplier: CGFloat = 1.4
        /// Sent thumb multiplier.
        public static let sentThumbMultiplier: CGFloat = 4
        /// Sent file tile max multiplier.
        public static let sentFileMaxMultiplier: CGFloat = 2.5
        /// File glyph size.
        public static let fileGlyph: CGFloat = 20
    }

    /// Owner-request image cover and three-column gallery.
    public enum RequestMedia {
        /// Maximum height for a single cover image.
        public static let coverMaxHeight: CGFloat = 240
        /// Aspect ratio (width / height) for a single cover image.
        public static let coverAspectRatio: CGFloat = 1.6
    }

    /// An unknown host's mark on a link card.
    public static let linkHostMarkRadius: CGFloat = disc / 4

    /// Voice recognition's picture: one ray for each sample, around its round key.
    public enum VoiceRays {
        nonisolated public static let picture: CGFloat = 270
        /// How much larger the picture gets where the page gives it room.
        public static let most: CGFloat = 1.5
        public static let key: CGFloat = 84
        public static let keyGlyph: CGFloat = 32
        /// From the middle to where a ray starts, a ray's width, an empty place's length, a sample's at rest.
        public static let inner: CGFloat = 56
        public static let ray: CGFloat = 4
        /// A ray's width when the rays stand close: its share of the room from one to the next.
        public static let rayShare: CGFloat = 0.5
        public static let place: CGFloat = 4
        public static let sample: CGFloat = 34
        /// The most a ray gains at rest from the samples past a full ring.
        public static let laps: CGFloat = 28
        /// The most a ray grows with the sound: a sample's, and an empty place's.
        public static let sampleReach: CGFloat = 50
        public static let placeReach: CGFloat = 26
    }
}
