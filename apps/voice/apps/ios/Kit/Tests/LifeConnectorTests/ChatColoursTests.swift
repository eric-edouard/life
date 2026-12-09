import Foundation
import Testing

@testable import LifeConnector

// Every network's bubble words, read on their fill in both themes. Life's own tokens, copied from `Palette.swift`
// (fg, bg, paper) and `Metrics.Opacity.wash`: a draft and his earlier lines are Life's ink on the network's wash.
private let fg = ChatColours.Pair(dark: 0xfff8ea, light: 0x0d0e11)
private let grounds = [
    ChatColours.Pair(dark: 0x000000, light: 0xf3f4f5), ChatColours.Pair(dark: 0x131416, light: 0xfbfbfa),
]
private let wash = 0.14

private func luminance(_ hex: UInt32) -> Double {
    let channels = [hex >> 16 & 0xFF, hex >> 8 & 0xFF, hex & 0xFF].map { Double($0) / 255 }
    let linear = channels.map { $0 <= 0.03928 ? $0 / 12.92 : pow(($0 + 0.055) / 1.055, 2.4) }
    return 0.2126 * linear[0] + 0.7152 * linear[1] + 0.0722 * linear[2]
}

private func contrast(_ a: UInt32, _ b: UInt32) -> Double {
    let (l1, l2) = (luminance(a), luminance(b))
    return (max(l1, l2) + 0.05) / (min(l1, l2) + 0.05)
}

/// `top` at `alpha` over `ground`.
private func over(_ top: UInt32, _ alpha: Double, _ ground: UInt32) -> UInt32 {
    [16, 8, 0].reduce(0) { hex, shift in
        let mixed = Double(top >> UInt32(shift) & 0xFF) * alpha + Double(ground >> UInt32(shift) & 0xFF) * (1 - alpha)
        return hex | UInt32(mixed.rounded()) << UInt32(shift)
    }
}

@Test(arguments: ChatColours.networks)
func aDraftsWordsReadOnItsWash(network: String) throws {
    let colours = try #require(ChatColours.of(network))
    for ground in grounds {
        let themes = [(colours.accent.dark, fg.dark, ground.dark), (colours.accent.light, fg.light, ground.light)]
        for (accent, ink, page) in themes {
            #expect(contrast(over(accent, wash, page), ink) >= 4.5, "\(network) draft on \(String(page, radix: 16))")
        }
    }
}

// ponytail: 3:1, not 4.5: iMessage's own blue under white reads 3.6:1 and Life draws each app's sent bubble as the app
// does; a network below 3 gets dark words instead (LINE).
@Test(arguments: ChatColours.networks)
func hisSentWordsReadOnTheNetworksColour(network: String) throws {
    let colours = try #require(ChatColours.of(network))
    for stop in colours.sent {
        for (fill, text) in [(stop.dark, colours.text.dark), (stop.light, colours.text.light)] {
            #expect(contrast(fill, text) >= 3, "\(network) sent \(String(fill, radix: 16))")
        }
    }
}
