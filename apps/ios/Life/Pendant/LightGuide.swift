import Incidents
import LifeReadState
import LifeUI
import LifeWire
import PendantProtocol
import SwiftUI

/// What a pendant's light means, a sheet from Settings › Pendant and from the Pendant screen's problems: the paired
/// model's table (a choice when none is paired), each light in its real colours blinking its real pattern, held still under
/// Reduce Motion. The paired pendant's brightness leads it. Kit's `PendantLight` holds every word.
struct LightGuide: View {
    @Environment(CaptureStore.self) private var capture
    @Environment(ReadStore<SettingsView>.self) private var settings
    @Environment(\.dismiss) private var dismiss

    /// `phone.pendantLight`, while one pendant is paired.
    private var brightness: Setting? {
        guard capture.hasKnownPendant, let view = settings.value,
            let setting = view.setting("phone.pendantLight"),
            isVisibleSetting(setting, view: view)
        else { return nil }
        return setting
    }

    var body: some View {
        VStack(alignment: .leading, spacing: Metrics.Spacing.xl) {
            if let brightness { SettingsBlock { LiveSettingRow(setting: brightness) } }
            ModelLightGuide(kind: capture.guidanceKind)
        }
        .sheetScroll { SheetHeader(title: "Light guide") { dismiss() } }
        .readingWidth()
        .background(Palette.sheet)
        .presentationBackground(Palette.sheet)
        .accessibilityIdentifier("pendant.lightGuide")
    }
}

struct ModelLightGuide: View {
    let kind: DeviceKind?
    @State private var selected: DeviceKind?

    var body: some View {
        if kind == nil {
            Picker("Which pendant?", selection: $selected) {
                Text("Choose a pendant").tag(nil as DeviceKind?)
                ForEach(DeviceKind.allCases, id: \.self) { model in
                    Text(model.modelName).tag(Optional(model))
                }
            }
        }
        if let model = kind ?? selected {
            LightGuideRows(kind: model, label: model.modelName, surface: .sheet)
        }
    }
}

/// Setup shows just the selected model inline, without the paired device's brightness setting.
struct LightGuideRows: View {
    let kind: DeviceKind
    var label: String?
    var surface = Surface.page
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    var body: some View {
        TimelineView(.animation(minimumInterval: 1.0 / 30, paused: reduceMotion)) { timeline in
            let time = reduceMotion ? nil : timeline.date.timeIntervalSinceReferenceDate
            let lights = PendantLight.all(kind)
            VStack(alignment: .leading, spacing: Metrics.Spacing.xl) {
                RowGroup(label: label, surface: surface) {
                    rows(lights.filter { !$0.isProblem }, time)
                }
                RowGroup(label: "When something’s wrong", surface: surface) {
                    rows(lights.filter(\.isProblem), time)
                }
            }
        }
    }

    private func rows(_ lights: [PendantLight], _ time: TimeInterval?) -> some View {
        ForEach(lights) { light in
            Row(title: light.means, detail: [light.looks, light.todo].compactMap(\.self).joined(separator: ". ")) {
                LightPicture(light: light, time: time)
            }
        }
    }
}

/// A light as a picture: its real colours, its real pattern, sunk into a faceplate. Words say the same beside it.
struct LightPicture: View {
    let light: PendantLight
    let time: TimeInterval?

    var body: some View {
        let lit = light.lit(at: time)
        ZStack {
            Circle().fill(Palette.bg)
            ZStack {
                Circle().fill(Palette.tint)
                if let lit { LightDot(color: lit.colour.led, intensity: lit.level) }
            }
            .frame(width: 10, height: 10)
        }
        .frame(width: 30, height: 30)
        .accessibilityHidden(true)
    }
}

private struct LightDot: View {
    let color: Color
    let intensity: Double

    var body: some View {
        Circle()
            .fill(color)
            .shadow(color: color.opacity(0.8), radius: 3)
            .shadow(color: color.opacity(0.4), radius: 7)
            .opacity(intensity)
    }
}

extension PendantLight.Colour {
    /// The LED's own colour, not the app's palette (the design-system gate exempts this file for it).
    var led: Color {
        switch self {
        case .white: Color.white
        case .orange: Color(red: 1, green: 0.62, blue: 0.04)
        case .green: Color(red: 0.19, green: 0.82, blue: 0.35)
        case .blue: Color(red: 0.04, green: 0.52, blue: 1)
        case .purple: Color(red: 0.75, green: 0.35, blue: 0.95)
        case .red: Color(red: 1, green: 0.27, blue: 0.23)
        }
    }
}

/// One line on what the light says now, where it decides his next step (`PendantLight.Moment`). With no model known
/// (a first pairing from the sheet), no light advice.
struct LightHint: View {
    let moment: PendantLight.Moment
    let kind: DeviceKind?
    var alignment = TextAlignment.leading

    var body: some View {
        if let line = PendantLight.hint(moment, kind: kind) {
            Text(line).font(.line).foregroundStyle(Palette.muted).multilineTextAlignment(alignment)
                .fixedSize(horizontal: false, vertical: true)
                .accessibilityIdentifier("pendant.lightHint")
        }
    }
}
