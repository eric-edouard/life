import LifeConnector
import LifeUI
import SwiftUI

/// The Face ID before Send setting: one switch, the same in Settings and in a settings block in the thread, turned off
/// only after his Face ID (`PhoneSettings.setFaceIDBeforeSend`). It covers only sends answered from this app (and its
/// notifications); another client with his token can still answer a card's outgoing option without it (`SECURITY.md`).
struct FaceIDRow: View {
    @AppStorage(AppGroup.Key.asksFaceIDToSend, store: AppGroup.defaults) private var asksFaceID = false
    @Environment(LifeStore.self) private var life

    var body: some View {
        SettingSwitchRow(title: "Face ID before Send", isOn: asksFaceID) { isOn in
            Task {
                if await PhoneSettings.setFaceIDBeforeSend(isOn, life: life) {
                    life.thread.note(.faceIDBeforeSend, isOn ? .on : .off)
                }
            }
        }
        .accessibilityIdentifier("settings.switch.faceIDToSend")
    }
}
