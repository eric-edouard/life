import CoreGraphics
import Foundation
import LifeWire
import Observation

/// The zoom and offset that frame a part of the computer's screen in the room the bars leave.
public struct ComputerScreenFocusTransform: Equatable, Sendable {
    /// What the bars over the picture cover.
    public struct Bars: Equatable, Sendable {
        public var top: CGFloat
        public var bottom: CGFloat
        public init(top: CGFloat = 0, bottom: CGFloat = 0) { (self.top, self.bottom) = (top, bottom) }
    }

    public let zoomScale: CGFloat
    public let contentOffset: CGPoint

    private init(zoomScale: CGFloat, contentOffset: CGPoint) {
        self.zoomScale = zoomScale
        self.contentOffset = contentOffset
    }

    /// `contentSize`: the picture as fitted at zoom 1.
    public init(
        focus: RequestForOwner.Option.ComputerFocus, contentSize: CGSize, viewportSize: CGSize, minZoom: CGFloat,
        maxZoom: CGFloat, bars: Bars = Bars()
    ) {
        let isUsable =
            focus.isValid && contentSize.width > 0 && contentSize.height > 0 && viewportSize.width > 0
            && viewportSize.height > 0
        guard isUsable else {
            self.init(zoomScale: minZoom, contentOffset: .zero)
            return
        }
        let height = max(viewportSize.height - bars.top - bars.bottom, 1)
        let fitting = min(
            viewportSize.width / (focus.width * contentSize.width), height / (focus.height * contentSize.height))
        self.init(
            zoomScale: min(max(fitting, minZoom), maxZoom),
            centre: CGPoint(x: focus.x + focus.width / 2, y: focus.y + focus.height / 2), contentSize: contentSize,
            viewportSize: viewportSize, bars: bars)
    }

    /// `centre` (fractions of the picture) in the middle of the room, as near as the picture's edges allow.
    public init(zoomScale: CGFloat, centre: CGPoint, contentSize: CGSize, viewportSize: CGSize, bars: Bars = Bars()) {
        let zoomed = CGSize(width: contentSize.width * zoomScale, height: contentSize.height * zoomScale)
        let insets = Self.insets(contentSize: zoomed, viewportSize: viewportSize, bars: bars)
        let x = zoomed.width * centre.x - viewportSize.width / 2
        let y = zoomed.height * centre.y - (viewportSize.height + bars.top - bars.bottom) / 2
        self.zoomScale = zoomScale
        contentOffset = CGPoint(
            x: max(-insets.side, min(x, zoomed.width - viewportSize.width + insets.side)),
            y: max(-insets.top, min(y, zoomed.height - viewportSize.height + insets.bottom)))
    }

    /// The room around the zoomed picture (`contentSize`): it is centred while smaller than the page, and its edges come
    /// out from under the bars.
    public static func insets(contentSize: CGSize, viewportSize: CGSize, bars: Bars)
        -> (side: CGFloat, top: CGFloat, bottom: CGFloat)
    {
        let side = max(0, (viewportSize.width - contentSize.width) / 2)
        let above = max(0, (viewportSize.height - contentSize.height) / 2)
        return (side, max(above, bars.top), max(above, bars.bottom))
    }

    /// Whether what he sees is still this framing, give or take a nudge.
    public func isNear(zoomScale: CGFloat, contentOffset: CGPoint, viewportSize: CGSize) -> Bool {
        abs(zoomScale / self.zoomScale - 1) < 0.1
            && abs(contentOffset.x - self.contentOffset.x) < viewportSize.width * 0.1
            && abs(contentOffset.y - self.contentOffset.y) < viewportSize.height * 0.1
    }
}

/// The part of the screen a card frames: held on the display it opened on, and let go for good once another one shows.
@preconcurrency @MainActor @Observable public final class ComputerScreenFocus {
    private let rect: RequestForOwner.Option.ComputerFocus?
    private var display: UInt32?
    private var isDropped = false
    /// He moved or zoomed the picture away from it.
    public var isAway = false
    /// Frames it again: the surface's.
    @ObservationIgnored public var reframe: (@MainActor () -> Void)?

    @preconcurrency
    public init(_ rect: RequestForOwner.Option.ComputerFocus?) { self.rect = rect }

    /// What to frame on `screen`; nil: nothing, he sees it whole.
    public func target(on screen: ComputerScreen.Screen) -> RequestForOwner.Option.ComputerFocus? {
        isDropped || screen.isPhoneScreen || (display ?? screen.display) != screen.display ? nil : rect
    }

    /// The screen shown now.
    public func saw(_ screen: ComputerScreen.Screen) {
        if target(on: screen) == nil { isDropped = true }
        if display == nil { display = screen.display }
    }
}
