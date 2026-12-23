import AVFAudio
import Foundation
import LifeAppWire

/// Plays one short clip at a time in Life.app itself.
@MainActor
final class ClipPlayer {
    private var player: AVAudioPlayer?

    /// Plays `wav` from its start, or stops the one playing (nil); false when it can't be played.
    func play(_ wav: Data?) -> Bool {
        player?.stop()
        player = nil
        guard let wav else { return true }
        do { player = try AVAudioPlayer(data: wav) } catch {
            HelperRead.log(error)
            return false
        }
        return player?.play() == true
    }
}
