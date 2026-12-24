import CoreGraphics
import Foundation
import ObjectiveC.runtime
import ScreenRules

// Minimal Objective-C protocol bindings for CoreGraphics' CGVirtualDisplay classes.
// Looked up dynamically via NSClassFromString so builds never depend on private SDK headers and degrade cleanly if
// unavailable.

@objc private protocol CGVDDescriptor {
    func setName(_ name: NSString)
    func setVendorID(_ vendorID: UInt32)
    func setProductID(_ productID: UInt32)
    func setSerialNum(_ serialNum: UInt32)
    func setMaxPixelsWide(_ width: UInt32)
    func setMaxPixelsHigh(_ height: UInt32)
    func setSizeInMillimeters(_ size: CGSize)
    func setQueue(_ queue: DispatchQueue)
    func setRedPrimary(_ point: CGPoint)
    func setGreenPrimary(_ point: CGPoint)
    func setBluePrimary(_ point: CGPoint)
    func setWhitePoint(_ point: CGPoint)
}

@objc private protocol CGVDSettings {
    func setHiDPI(_ hiDPI: UInt32)
    func setModes(_ modes: NSArray)
}

@objc private protocol CGVDDisplay {
    var displayID: UInt32 { get }
    func applySettings(_ settings: AnyObject) -> Bool
}

/// A temporary portrait macOS virtual display backed by CoreGraphics `CGVirtualDisplay`.
/// Dropping or calling `destroy()` tears it down immediately so macOS returns all windows to the Mac's real display.
@MainActor final class VirtualDisplay {
    let displayID: CGDirectDisplayID
    private var handle: AnyObject?

    init?(spec: ScreenPhoneDisplay.Spec) {
        guard
            let descriptorClass = NSClassFromString("CGVirtualDisplayDescriptor") as? NSObject.Type,
            let modeClass = NSClassFromString("CGVirtualDisplayMode") as? NSObject.Type,
            let settingsClass = NSClassFromString("CGVirtualDisplaySettings") as? NSObject.Type,
            let displayClass = NSClassFromString("CGVirtualDisplay") as? NSObject.Type
        else { return nil }

        let descriptorObj = descriptorClass.init()
        let descriptor = unsafeBitCast(descriptorObj, to: (any CGVDDescriptor).self)
        descriptor.setName("Life Phone Screen" as NSString)
        descriptor.setVendorID(0x1337)
        descriptor.setProductID(0x5048)
        descriptor.setSerialNum(1)
        descriptor.setMaxPixelsWide(UInt32(spec.pixelWidth))
        descriptor.setMaxPixelsHigh(UInt32(spec.pixelHeight))
        descriptor.setSizeInMillimeters(CGSize(width: spec.widthMillimeters, height: spec.heightMillimeters))
        descriptor.setQueue(DispatchQueue.global(qos: .userInteractive))
        // Standard sRGB primaries.
        descriptor.setRedPrimary(CGPoint(x: 0.64, y: 0.33))
        descriptor.setGreenPrimary(CGPoint(x: 0.30, y: 0.60))
        descriptor.setBluePrimary(CGPoint(x: 0.15, y: 0.06))
        descriptor.setWhitePoint(CGPoint(x: 0.3127, y: 0.3290))

        guard
            let mode = Self.makeMode(
                modeClass, width: UInt32(spec.width), height: UInt32(spec.height), refreshRate: 60.0),
            let displayObj = Self.makeDisplay(displayClass, descriptor: descriptorObj)
        else { return nil }

        let settingsObj = settingsClass.init()
        let settings = unsafeBitCast(settingsObj, to: (any CGVDSettings).self)
        settings.setHiDPI(1)
        settings.setModes([mode] as NSArray)

        let display = unsafeBitCast(displayObj, to: (any CGVDDisplay).self)
        guard display.applySettings(settingsObj), display.displayID != 0 else { return nil }
        self.displayID = display.displayID
        self.handle = displayObj
    }

    /// Destroys the virtual display immediately so macOS restores windows to physical displays.
    func destroy() {
        handle = nil
    }

    private static func alloc(_ cls: NSObject.Type) -> Unmanaged<AnyObject>? {
        let sel = NSSelectorFromString("alloc")
        guard let method = class_getClassMethod(cls, sel) else { return nil }
        typealias Fn = @convention(c) (AnyClass, Selector) -> Unmanaged<AnyObject>?
        return unsafeBitCast(method_getImplementation(method), to: Fn.self)(cls, sel)
    }

    private static func makeMode(
        _ cls: NSObject.Type, width: UInt32, height: UInt32, refreshRate: Double
    ) -> AnyObject? {
        let sel = NSSelectorFromString("initWithWidth:height:refreshRate:")
        guard let method = class_getInstanceMethod(cls, sel), let allocated = alloc(cls) else { return nil }
        typealias Fn = @convention(c) (Unmanaged<AnyObject>, Selector, UInt32, UInt32, Double) -> Unmanaged<AnyObject>?
        return unsafeBitCast(method_getImplementation(method), to: Fn.self)(
            allocated, sel, width, height, refreshRate
        )?.takeRetainedValue()
    }

    private static func makeDisplay(_ cls: NSObject.Type, descriptor: AnyObject) -> AnyObject? {
        let sel = NSSelectorFromString("initWithDescriptor:")
        guard let method = class_getInstanceMethod(cls, sel), let allocated = alloc(cls) else { return nil }
        typealias Fn = @convention(c) (Unmanaged<AnyObject>, Selector, AnyObject) -> Unmanaged<AnyObject>?
        return unsafeBitCast(method_getImplementation(method), to: Fn.self)(
            allocated, sel, descriptor
        )?.takeRetainedValue()
    }
}
