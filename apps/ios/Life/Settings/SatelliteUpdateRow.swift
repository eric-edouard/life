import LifeTransport
import LifeUI
import LifeWire
import SwiftUI

struct SatelliteUpdateRow: View {
    let satellite: HostUpdate.Satellite

    private var needsClick: Bool {
        satellite.state == "awake" && satellite.updateState == "needsClick"
    }
    private var isAsleepOrOffline: Bool {
        satellite.state == "asleep" || satellite.state == "offline" || satellite.state == "never_seen"
    }
    private var isPaused: Bool { satellite.state == "paused" }
    private var computerShape: ComputerShape {
        let shape = satellite.hostComputer?.shape ?? satellite.shape
        if shape == "mini" {
            return .mini(hasScreen: satellite.hostComputer?.hasScreen != false)
        }
        return .laptop
    }

    private var detail: String {
        switch satellite.state {
        case "never_seen": return "Waiting for helper"
        case "offline": return "Offline"
        case "asleep": return "Asleep"
        case "paused": return "Paused"
        case "updating": return "Updating…"
        default:
            if needsClick { return "Needs a click there" }
            if let version = satellite.version { return "Life \(version)" }
            return "Connected"
        }
    }

    var body: some View {
        HStack(spacing: Metrics.Spacing.m) {
            // Pick #2: Life's L appears only on the main computer; helper screen is lit but blank.
            LaptopPicture(
                screen: isAsleepOrOffline ? .dark : .blank,
                shape: computerShape,
                isShutLid: computerShape == .laptop && isAsleepOrOffline,
                isPaused: isPaused,
                isDimmed: computerShape != .laptop && isAsleepOrOffline
            )
            .frame(width: 38)
            .accessibilityHidden(true)
            VStack(alignment: .leading, spacing: 2) {
                Text(satellite.name)
                    .font(.rowTitle)
                    .foregroundStyle(Palette.fg)
                Text(detail)
                    .font(.line)
                    .foregroundStyle(needsClick ? Palette.flag : Palette.muted)
            }
            Spacer(minLength: Metrics.Spacing.s)
        }
        .padding(.vertical, Metrics.Spacing.xs)
        .accessibilityElement(children: .combine)
    }
}

/// Top-of-Settings Update card on iPhone (matching Android's UpdateRow).
