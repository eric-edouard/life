import LifeConnector
import SwiftUI

/// The Face ID before Send setting: one switch, the same in Settings and in a settings block in the thread.
struct FaceIDRow: View {
    @AppStorage(AppGroup.Key.asksFaceIDToSend, store: AppGroup.defaults) private var asksFaceID = false
    @Environment(LifeStore.self) private var life

    var body: some View {
        SettingSwitchRow(title: "Face ID before Send", isOn: asksFaceID) {
            asksFaceID = $0
            life.thread.note(.faceIDBeforeSend, $0 ? .on : .off)
        }
            .accessibilityIdentifier("settings.switch.faceIDToSend")
    }
}
