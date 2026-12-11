import CoreAudio
import Foundation

public enum Audio {
    static func property(
        _ selector: AudioObjectPropertySelector,
        scope: AudioObjectPropertyScope = kAudioObjectPropertyScopeGlobal
    ) -> AudioObjectPropertyAddress {
        AudioObjectPropertyAddress(
            mSelector: selector, mScope: scope, mElement: kAudioObjectPropertyElementMain)
    }

    /// One object per process using audio.
    public static func processes() -> [AudioObjectID] {
        var address = property(kAudioHardwarePropertyProcessObjectList)
        let system = AudioObjectID(kAudioObjectSystemObject)
        var size: UInt32 = 0
        guard AudioObjectGetPropertyDataSize(system, &address, 0, nil, &size) == noErr else { return [] }
        var ids = [AudioObjectID](repeating: 0, count: Int(size) / MemoryLayout<AudioObjectID>.size)
        guard AudioObjectGetPropertyData(system, &address, 0, nil, &size, &ids) == noErr else { return [] }
        return ids
    }

    /// Audio devices that carry at least one input stream.
    static func inputDevices() -> [AudioObjectID] {
        var address = property(kAudioHardwarePropertyDevices)
        let system = AudioObjectID(kAudioObjectSystemObject)
        var size: UInt32 = 0
        guard AudioObjectGetPropertyDataSize(system, &address, 0, nil, &size) == noErr else { return [] }
        var ids = [AudioObjectID](repeating: 0, count: Int(size) / MemoryLayout<AudioObjectID>.size)
        guard AudioObjectGetPropertyData(system, &address, 0, nil, &size, &ids) == noErr else { return [] }
        var streams = property(kAudioDevicePropertyStreams, scope: kAudioDevicePropertyScopeInput)
        return ids.filter { device in
            var streamSize: UInt32 = 0
            return AudioObjectGetPropertyDataSize(device, &streams, 0, nil, &streamSize) == noErr && streamSize > 0
        }
    }

    static func bundleID(_ process: AudioObjectID) -> String? {
        var address = property(kAudioProcessPropertyBundleID)
        var size = UInt32(MemoryLayout<Unmanaged<CFString>?>.size)
        var value: Unmanaged<CFString>?
        let status = withUnsafeMutablePointer(to: &value) {
            AudioObjectGetPropertyData(process, &address, 0, nil, &size, $0)
        }
        guard status == noErr, let value else { return nil }
        return value.takeRetainedValue() as String
    }

    /// Its bundle id, or for a process without one, its executable's name.
    public static func name(_ process: AudioObjectID) -> String? {
        if let id = bundleID(process), !id.isEmpty { return id }
        var address = property(kAudioProcessPropertyPID)
        var size = UInt32(MemoryLayout<pid_t>.size)
        var pid: pid_t = 0
        guard AudioObjectGetPropertyData(process, &address, 0, nil, &size, &pid) == noErr, pid > 0 else { return nil }
        var name = [UInt8](repeating: 0, count: 256)
        let length = proc_name(pid, &name, UInt32(name.count))
        return length > 0 ? String(decoding: name.prefix(Int(length)), as: UTF8.self) : nil
    }

    public static func isCapturing(_ process: AudioObjectID) -> Bool {
        var address = property(kAudioProcessPropertyIsRunningInput)
        var size = UInt32(MemoryLayout<UInt32>.size)
        var value: UInt32 = 0
        return AudioObjectGetPropertyData(process, &address, 0, nil, &size, &value) == noErr && value != 0
    }
}

extension Helper {
    /// Audio listeners and the fallback flag scan share the existing FIFO queue.
    func startAudio() {
        var address = Audio.property(kAudioHardwarePropertyProcessObjectList)
        AudioObjectAddPropertyListenerBlock(AudioObjectID(kAudioObjectSystemObject), &address, queue) {
            [self] _, _ in rewatch()
        }
        var devicesAddress = Audio.property(kAudioHardwarePropertyDevices)
        AudioObjectAddPropertyListenerBlock(AudioObjectID(kAudioObjectSystemObject), &devicesAddress, queue) {
            [self] _, _ in
            rewatchDevices()
            refresh()
        }
        rewatch()
        // Each process's input flag has a listener (rewatch) and each input device's running-somewhere flag has
        // one (rewatchDevices). Core Audio doesn't always call the per-process listener for DirectCoreAudio
        // clients (FluidVoice), so a 500 ms read of the flags backs it up when another app already holds the mic:
        // start and stop lag stay well inside the server's padding.
        let check = DispatchSource.makeTimerSource(queue: queue)
        check.schedule(
            deadline: .now() + .milliseconds(500), repeating: .milliseconds(500), leeway: .milliseconds(50))
        check.setEventHandler { [self] in
            checks += 1
            // Every 5 s, look for processes or input devices added without a system listener firing.
            if checks % 10 == 0 { rewatch() } else { refresh() }
        }
        check.resume()
        checker = check
    }

    /// Follows the processes using audio as they come and go (launched, quit, updated).
    func rewatch() {
        rewatchDevices()
        var current: [AudioObjectID: String] = [:]
        for process in Audio.processes() {
            if let name = watched[process]?.name ?? Audio.name(process) { current[process] = name }
        }
        var address = Audio.property(kAudioProcessPropertyIsRunningInput)
        for (process, entry) in watched where current[process] == nil {
            AudioObjectRemovePropertyListenerBlock(process, &address, queue, entry.listener)
            watched[process] = nil
        }
        for (process, name) in current where watched[process] == nil {
            let listener: AudioObjectPropertyListenerBlock = { [self] _, _ in refresh() }
            AudioObjectAddPropertyListenerBlock(process, &address, queue, listener)
            watched[process] = (name, listener)
        }
        refresh()
    }

    /// Watches each input device's running flag so DirectCoreAudio starts and stops wake `refresh()` immediately.
    func rewatchDevices() {
        let current = Set(Audio.inputDevices())
        var address = Audio.property(kAudioDevicePropertyDeviceIsRunningSomewhere)
        for (device, listener) in inputDevices where !current.contains(device) {
            AudioObjectRemovePropertyListenerBlock(device, &address, queue, listener)
            inputDevices[device] = nil
        }
        for device in current where inputDevices[device] == nil {
            let listener: AudioObjectPropertyListenerBlock = { [self] _, _ in refresh() }
            AudioObjectAddPropertyListenerBlock(device, &address, queue, listener)
            inputDevices[device] = listener
        }
    }

    /// The processes capturing now, by name, sorted and once each.
    func capturing() -> [String] {
        Set(watched.filter { Audio.isCapturing($0.key) }.map(\.value.name)).sorted()
    }

    func refresh() {
        let now = capturing()
        guard now != reported else { return }
        log("capturing: \(now.isEmpty ? "nothing" : now.joined(separator: ", "))")
        reported = now
        enqueue(capturing: now)
    }

}
