import Foundation
import Glance
import UIKit

/// The newest ask he typed in the app, outside Life (`LifeThread.onAskedChange`): it leads Life's Live Activity
/// (`LifeActivityHost`) from the moment he sends it, by Kit's `AskedOutside`. His computer moves it on from there.
@MainActor
final class AskedLiveActivity {
    private let host: LifeActivityHost
    private var outside = AskedOutside()

    init(host: LifeActivityHost) {
        self.host = host
        host.onEvent.append { [weak self] event in
            switch event {
            case .appeared(let state), .pushed(let state): self?.outside.heardFromComputer(state.id)
            case .gone(let id, _): self?.outside.gone(id)
            }
        }
    }

    func follow(_ ask: AskedAsk?) {
        for command in outside.follow(ask, isInFront: UIApplication.shared.applicationState == .active) {
            switch command {
            case .start(let id, let state):
                if case .refused = host.start(id, .asked(state: state)) { outside.gone(id) }
            case .update(let id, let state): host.update(id, .asked(state: state))
            case .end(let id, let state, let stays): host.end(id, state.map { .asked(state: $0) }, stays: stays)
            }
        }
    }
}
