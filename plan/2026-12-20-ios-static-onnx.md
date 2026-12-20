# Keep the static ONNX runtime out of embedded frameworks [REVIEWING]

Created: 2026-12-20
Updated: 2026-12-20
Branch: t3/windows-ios-install-readiness

TestFlight rejected the iPhone app with ITMS-90208 on onnxruntime.framework.
The pinned device slice is a static archive with headers and a plist. Xcode links it into Life and also
copies a framework with a replacement executable. Keep LiveKitWakeWord, the pinned dependencies and iOS 26.5.
Remove only the redundant embedded copy in the app target after embedding and before app signing. Verify
the build product is static before removal and fail if it changes. Leave unrelated frameworks and source
packages alone. No signing or distribution policy changes. If this fails, keep the previous internal build.

## Milestones

- [x] Packaging · Exercise the app build phase on synthetic absent, static and nonstatic inputs, preserving other frameworks. Generate the project and archive. Check the app has ONNX linked, no runtime dependency on the removed copy, valid signatures and the Omi image.
- [ ] Delivery · Verify the replacement in the existing internal TestFlight group, including Apple's minimum OS. Check Windows installer, speech, pairing and phone compatibility separately. Physical acceptance remains on the pilot devices.

## Outcome

The device archive log shows the injected stub, the removal phase, then app signing in that order.
The exported IPA passed deep signature verification. ONNX session code remains in Life without a dynamic
ONNX dependency. The app and its three phone extensions target iOS 26.5. The bundled Omi firmware matches
the source bytes. Synthetic phase tests passed. Track Apple acceptance and the device session privately.
