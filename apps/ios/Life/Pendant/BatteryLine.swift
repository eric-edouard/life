import Capture
import CaptureTypes
import Incidents
import LifeUI
import ServerAPI
import SwiftUI

/// The Pendant's battery: the level drawn, its figure, and how long it lasts as it is used now.
struct BatteryLine: View {
    struct Battery: Equatable {
        var percent: Int
        var isCurrent: Bool
        var charge: ChargeReading
        var isLow: Bool
        /// Learned from its own drain; `nil` until enough was seen or while charging/unknown.
        var timeLeft: Duration?
        var at: Date

        var isCharging: Bool { charge == .charging }
    }

    let battery: Battery
    /// Says "Charge it soon." beside the level, or under it where that is too wide.
    var needsCharge = false

    var body: some View {
        if needsCharge {
            ViewThatFits(in: .horizontal) {
                HStack(spacing: Metrics.Spacing.s) {
                    level
                    chargeSoon
                }
                VStack(spacing: Metrics.Spacing.xs) {
                    level
                    chargeSoon
                }
            }
        } else {
            level
        }
    }

    private var chargeSoon: some View {
        Text("Charge it soon.").font(.bodyStrong).foregroundStyle(Palette.flag).multilineTextAlignment(.center)
    }

    private var level: some View {
        HStack(spacing: Metrics.Spacing.s) {
            BatteryGlyph(
                percent: battery.percent,
                tone: battery.isLow ? Palette.flag : battery.isCharging ? Palette.ok : Palette.fg,
                charging: battery.isCharging, isCurrent: battery.isCurrent,
                trackColor: Palette.tint, dimColor: Palette.faint.opacity(Metrics.Opacity.dim),
                boltColor: Palette.fg, boltShadowColor: Palette.bg,
                terminalSpacing: Metrics.Spacing.xs / 4)
            Text(words).font(.line).foregroundStyle(battery.isLow ? Palette.flag : Palette.muted).monospacedDigit()
                .contentTransition(.numericText())
        }
        .motion(Motion.standard, value: battery)
        .accessibilityElement(children: .combine).accessibilityLabel("Battery \(words)")
        .accessibilityIdentifier("pendant.battery")
    }

    private var words: String {
        let level = "\(battery.percent)%"
        if !battery.isCurrent { return "\(level) \(ReportedPendant.whenPhrase(battery.at))" }
        return level + battery.charge.liveSuffix(timeLeft: battery.timeLeft?.roughWords)
    }
}

extension CaptureFacts {
    /// The level as last reported, `nil` before the first report.
    func battery(now: Date) -> BatteryLine.Battery? {
        guard let level = status.batteryPercent else { return nil }
        let isConnected = if case .ready = status.connection { true } else { false }
        let isCurrent = EvidenceFreshness.isCurrent(level.at, connected: isConnected, now: now)
        let charge = isCurrent ? status.liveChargeReading(now: now) : .unknown
        let isRecording = status.lastKnownRecording?.value == .recording
        return .init(
            percent: level.value, isCurrent: isCurrent, charge: charge,
            isLow: charge.isLow(percent: level.value, isCurrent: isCurrent),
            timeLeft: charge == .notCharging ? batteryLife.timeLeft(recording: isRecording, from: level.value) : nil,
            at: level.at)
    }
}

extension Duration {
    /// "14 hr", "3 days": a learned estimate, never finer than it is.
    var roughWords: String {
        let units: Set<Duration.UnitsFormatStyle.Unit> =
            self < .seconds(3_600) ? [.minutes] : self < .seconds(2 * 86_400) ? [.hours] : [.days]
        return formatted(.units(allowed: units, width: .abbreviated))
    }
}
