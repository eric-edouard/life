import Foundation
import IOKit.ps
import IOKit.pwr_mgt

/// Holds off idle sleep while the Mac is on power, so model calls run while the owner is away. The screen still sleeps,
/// and closing the lid still sleeps the Mac (the helper then says "sleep"). On battery, macOS decides.
enum StayAwake {
    /// Touched only on the main run loop.
    nonisolated(unsafe) private static var assertion: IOPMAssertionID?

    static func start() {
        update()
        let source = IOPSNotificationCreateRunLoopSource({ _ in StayAwake.update() }, nil).takeRetainedValue()
        CFRunLoopAddSource(CFRunLoopGetMain(), source, .defaultMode)
    }

    static func update() {
        let info = IOPSCopyPowerSourcesInfo().takeRetainedValue()
        let onPower = IOPSGetProvidingPowerSourceType(info)?.takeUnretainedValue() as String? == kIOPMACPowerKey
        if onPower, assertion == nil {
            var id = IOPMAssertionID(0)
            let created = IOPMAssertionCreateWithName(
                kIOPMAssertionTypePreventUserIdleSystemSleep as CFString, IOPMAssertionLevel(kIOPMAssertionLevelOn),
                "voice: summaries run while the Mac is on power" as CFString, &id)
            if created == kIOReturnSuccess {
                assertion = id
                log("on power: idle sleep held off")
            }
        } else if !onPower, let id = assertion {
            IOPMAssertionRelease(id)
            assertion = nil
            log("on battery: idle sleep allowed")
        }
    }
}
