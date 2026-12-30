# Life Finder installer [REVIEWING]

Created: 2026-12-29
Updated: 2026-12-29
Branch: t3/life-installer-refined

The owner approved refined A after a fresh Mac install showed Applications on the left with no instruction.
Keep the real app and Applications link. Give Finder a 680 × 440 light background, a single instruction
in DM Sans, a small rounded arrow and 128 point icons, Life left. Windows uses an installer already.

## Milestones

- [x] Layout · Export the approved background at 1x and 2x. Keep the existing staging step in scripts/release/release.ts. Build a writable image, mount privately without Finder, write icon view and positions and a background alias on the mounted volume, detach in finally, convert to ULMO. Use pinned hash-checked pure Python ds-store and mac-alias wheels isolated in the build cache with a minimal environment. Bound subprocesses. No Finder automation or new access prompts in CI.
- [ ] Verify · Exercise a throwaway unsigned image on macOS, remount read-only, check the alias, layout, image, real app and symlink. Reject missing art and wrong positions. Keep all existing signing, notarization, gate and updater steps. Fail before signing on layout errors. Never publish during testing.
- [ ] Review · Independent review and static checks. A future release verifies signed installation. Revert the layout change to recover the prior packaging.

Review corrections. Commit a single tiffutil HiDPI TIFF with both raster sizes and verify its bytes.
Stage it before hdiutil create on HFS+ with extra space, private scratch mountpoint, nobrowse and
noautoopen. Allow for the title bar. Use cachedDownload for both pinned wheels and Python isolated
mode with explicit wheel paths. Check python3 in the workflow. Run the same verifier on the converted
image before signing and in check-mac-dmg.ts on the signed volume. Reuse detachDmg.
