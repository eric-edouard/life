import LifeNavigation
import LifeSettingsMeta
import LifeReadState
import LifeUI
import LifeWire
import SwiftUI

extension SettingsAsk {
    static let phone = SettingsAsk(
        screen: "settings/phone", examples: ["Use dark mode", "Make your answers a little bigger"])
}

/// The phone: how Life looks and feels on it.
struct PhoneAreaPage: View {
    @Environment(LifeSettingsActions.self) private var settingsActions

    var body: some View {
        PhoneAreaContent().task { await settingsActions.refreshSettings() }
    }
}

private struct PhoneAreaContent: View {
    @Environment(ReadStore<SettingsView>.self) private var settings
    @Environment(OutsideThreadDoor.self) private var door
    @State private var pending: SettingValue?

    var body: some View {
        let view = settings.value
        let appearance = view?.setting(SettingsMap.appearance)
        PicturePage(title: SettingsArea.phone.title, isWide: true, place: .phone) {
            OwnAlertCard(thing: .phone).padding(.bottom, Metrics.Spacing.l)
            if let appearance {
                AreaChoice(setting: appearance, pending: $pending)
            } else if view == nil {
                ReadWait(state: settings[""])
            }
        } picture: {
            if let appearance, !appearance.isUnavailable,
                let look = (pending ?? appearance.value).text.flatMap(PhoneSettingValues.Appearance.init)
            {
                let isHapticsOn = view?.phone.isHapticsOn == true
                ExampleFigure(caption: "Example", spoken: Self.spoken(look, isHapticsOn: isHapticsOn)) {
                    PhoneLookPicture(look: look, isHapticsOn: isHapticsOn)
                }
            }
        } choices: {
            if view != nil {
                AreaSettingLine(key: SettingsMap.haptics)
                if PhoneServices.needsPhoneSetup {
                    SettingsRowButton(
                        title: NewPhoneStage.name, detail: "Show its pairing code here", id: "phone.move",
                        zooming: { door.open(.settings(.phoneSheet(.newPhone)), zoom: .from($0)) })
                }
                namedPlaceRow { NamedPlaceRow(area: .phone) }
            }
        }
    }

    private static func spoken(_ look: PhoneSettingValues.Appearance, isHapticsOn: Bool) -> String {
        let phone =
            switch look {
            case .auto: "Life is light or dark, as your \(DestinationCopy.phone) is"
            case .light: "Life is light"
            case .dark: "Life is dark"
            }
        return isHapticsOn ? "\(phone), and taps you can feel are on." : "\(phone)."
    }
}

/// The phone in the look he chose, half and half when it follows the phone; it buzzes while haptics are on.
private struct PhoneLookPicture: View {
    let look: PhoneSettingValues.Appearance
    let isHapticsOn: Bool

    private static let box = CGSize(width: 160, height: 150)
    private static let handset = 76.0
    private static let waves: [(x: Double, top: Double, bend: Double, height: Double)] = [
        (28, 56, -9, 38), (12, 44, -15, 62), (132, 56, 9, 38), (148, 44, 15, 62),
    ]

    var body: some View {
        GeometryReader { space in
            let scale = space.size.height / Self.box.height
            Canvas { context, _ in
                guard isHapticsOn else { return }
                context.scaleBy(x: scale, y: scale)
                for (x, top, bend, height) in Self.waves {
                    var wave = Path()
                    wave.move(to: CGPoint(x: x, y: top))
                    wave.addQuadCurve(
                        to: CGPoint(x: x, y: top + height), control: CGPoint(x: x + bend, y: top + height / 2))
                    context.stroke(
                        wave, with: .color(Palette.fg), style: StrokeStyle(lineWidth: 4, lineCap: .round))
                }
            }
            ZStack {
                HandsetPicture().environment(\.colorScheme, look == .dark ? .dark : .light)
                if look == .auto {
                    HandsetPicture().environment(\.colorScheme, .dark)
                        .mask(alignment: .trailing) { Rectangle().frame(width: Self.handset * scale / 2) }
                }
            }
            .frame(width: Self.handset * scale, height: space.size.height)
            .position(x: space.size.width / 2, y: space.size.height / 2)
        }
        .aspectRatio(Self.box, contentMode: .fit)
        .frame(height: Metrics.Settings.phoneOnPage)
        .frame(maxWidth: .infinity)
        .motion(Motion.standard, value: isHapticsOn)
        .accessibilityHidden(true)
    }
}

#if DEBUG
    #Preview("Phone") { PhoneAreaContent().areaPreview() }
    #Preview("Phone, light, no haptics") {
        PhoneAreaContent().areaPreview(["phone.appearance": #""light""#, "phone.haptics": "false"])
    }
    #Preview("Phone, dark") {
        PhoneAreaContent().areaPreview(["phone.appearance": #""dark""#]).preferredColorScheme(.dark)
    }
    #Preview("Phone, unknown") { PhoneAreaContent().areaPreview(unknown: ["phone.appearance", "phone.haptics"]) }
    #Preview("Phone, nothing read") { PhoneAreaContent().areaPreview(isRead: false) }
    #Preview("Phone, large text") { PhoneAreaContent().areaPreview().dynamicTypeSize(.accessibility2) }
#endif
