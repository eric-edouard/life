import LifeOnboarding
import Testing

/// A made-up device's camera: what it says, what its question ends in, and what the screen did.
@MainActor private final class Device {
    var access: CameraAccess
    var answer: CameraAccess?
    var opened = 0
    var scans = 0
    var holdsAnswer = false
    private var held: CheckedContinuation<Void, Never>?

    init(_ access: CameraAccess, answer: CameraAccess? = nil) { (self.access, self.answer) = (access, answer) }

    lazy var camera = ScannerCamera(
        read: { self.access },
        ask: {
            if self.holdsAnswer { await withCheckedContinuation { self.held = $0 } }
            if let answer = self.answer { self.access = answer }
            return self.access
        },
        openSettings: { self.opened += 1 })

    func tap() async {
        camera.tap { self.scans += 1 }
        await settle()
    }
    func comeBack() { camera.returned { self.scans += 1 } }
    func letAnswer() async {
        held?.resume()
        held = nil
        await settle()
    }
    private func settle() async { for _ in 0..<20 { await Task.yield() } }
}

@MainActor @Suite struct ScannerCameraTests {
    @Test func allowedScansAtTheTap() async {
        for device in [Device(.allowed), Device(.notAsked, answer: .allowed)] {
            await device.tap()
            #expect(device.scans == 1 && device.opened == 0 && device.camera.problem == nil)
            device.comeBack()
            #expect(device.scans == 1)
        }
    }

    @Test func aRefusalOpensSettingsOnlyAtTheNextTapAndResumesOnce() async {
        let device = Device(.notAsked, answer: .denied)
        await device.tap()
        #expect(device.camera.problem == .denied && device.opened == 0 && device.scans == 0)
        await device.tap()
        #expect(device.opened == 1)
        device.answer = nil
        device.access = .allowed
        device.comeBack()
        device.comeBack()
        #expect(device.scans == 1 && device.opened == 1 && device.camera.problem == nil)
    }

    @Test func comingBackStillRefusedEndsThatAttempt() async {
        let device = Device(.denied)
        await device.tap()
        await device.tap()
        device.comeBack()
        #expect(device.camera.problem == .denied && device.opened == 1)
        // Allowed later, without going through the button: ready for a tap, never scanning by itself.
        device.access = .allowed
        device.comeBack()
        #expect(device.scans == 0 && device.camera.problem == nil)
    }

    @Test(arguments: [CameraAccess.restricted, .missing, .unknown])
    func anythingButARefusalNeverOpensSettings(_ access: CameraAccess) async {
        let device = Device(access)
        await device.tap()
        await device.tap()
        #expect(device.camera.problem == access && device.opened == 0 && device.scans == 0)
    }

    @Test func aQuestionLeftUnansweredIsUnknown() async {
        let device = Device(.notAsked)
        await device.tap()
        #expect(device.camera.problem == .unknown && device.opened == 0 && device.scans == 0)
    }

    @Test func leavingTheScreenEndsTheReturnAndALateAnswer() async {
        let device = Device(.denied)
        await device.tap()
        await device.tap()
        device.camera.leave()
        device.access = .allowed
        device.comeBack()
        #expect(device.scans == 0)

        let late = Device(.notAsked, answer: .allowed)
        late.holdsAnswer = true
        await late.tap()
        late.camera.leave()
        await late.letAnswer()
        #expect(late.scans == 0 && late.camera.problem == nil)
    }
}
