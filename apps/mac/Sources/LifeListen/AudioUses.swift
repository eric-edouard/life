import CoreAudio
import ListenRules

/// Who uses the microphone and the speakers now, as CoreAudio lists it: no permission, no sound. macOS lists processes
/// from 14.2 on; before, the list is empty and nothing is ever a call.
enum AudioUses {
    static func now() -> [CallGate.AudioUse] {
        processes().compactMap { process in
            guard let pid: Int32 = value(process, kAudioProcessPropertyPID, or: 0), pid > 0 else { return nil }
            return .init(
                process: pid, hasMicrophone: isRunning(process, kAudioProcessPropertyIsRunningInput),
                hasSpeakers: isRunning(process, kAudioProcessPropertyIsRunningOutput))
        }
    }

    private static func isRunning(_ process: AudioObjectID, _ property: AudioObjectPropertySelector) -> Bool {
        let running: UInt32? = value(process, property, or: 0)
        return running == 1
    }

    private static func address(_ property: AudioObjectPropertySelector) -> AudioObjectPropertyAddress {
        .init(
            mSelector: property, mScope: kAudioObjectPropertyScopeGlobal, mElement: kAudioObjectPropertyElementMain)
    }

    private static func processes() -> [AudioObjectID] {
        let system = AudioObjectID(kAudioObjectSystemObject)
        var list = address(kAudioHardwarePropertyProcessObjectList)
        var size: UInt32 = 0
        guard AudioObjectGetPropertyDataSize(system, &list, 0, nil, &size) == noErr, size > 0 else { return [] }
        var ids = [AudioObjectID](repeating: 0, count: Int(size) / MemoryLayout<AudioObjectID>.size)
        guard AudioObjectGetPropertyData(system, &list, 0, nil, &size, &ids) == noErr else { return [] }
        return Array(ids.prefix(Int(size) / MemoryLayout<AudioObjectID>.size))
    }

    /// One plain value; nil when the process ended since it was listed.
    private static func value<Value: BitwiseCopyable>(
        _ object: AudioObjectID, _ property: AudioObjectPropertySelector, or empty: Value
    ) -> Value? {
        var place = address(property)
        var value = empty
        var size = UInt32(MemoryLayout<Value>.size)
        let status = withUnsafeMutablePointer(to: &value) {
            AudioObjectGetPropertyData(object, &place, 0, nil, &size, $0)
        }
        return status == noErr ? value : nil
    }
}
