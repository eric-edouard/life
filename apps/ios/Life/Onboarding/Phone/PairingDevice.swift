import LifeUI
import SwiftUI

typealias PairingStart = PairPage

enum PairingDevice {
    static let name = "this phone"
    static let confirm = PhoneCopy.pairThisPhone
    static let connected = "Your computer and this iPhone now talk\nto each other, wherever you are."
    static let retry = "Scan again"
    static let refusal: String? = nil
}

struct LocalPairButton: View {
    let life: LifeStore
    @Binding var refusal: String?
    var body: some View { EmptyView() }
}
