# Android release builds

Build from the full checkout. The mobile group view needs the scripts, styles,
Markdown renderer and icons in `kh-link-desktop/src` alongside `android/`.
`:app:verifyWorkbenchAssets` checks page dependencies before packaging.
The release verifier also runs `aapt list -v` from the Android SDK build-tools
on the actual APK to catch incomplete builds left in the output directory.

A signed candidate can share a version with a stale build. The release task
stamps the APK with a fingerprint of the files selected by
`android/release-inputs.txt`, including the shared desktop workbench. Run
`node ops/verify-android-apk.cjs android/app/build/outputs/apk/release/app-release.apk <versionName> <versionCode>`
in the same checkout before distributing it (Node 22.20 or newer). The check
compares exact file bytes, so keep line endings consistent across machines.
Rebuild the release if the stamp is missing or differs. This check does not
cover the installed SDK or resolved external dependencies.

To exercise the packaged group view, set `KHLINK_WORKBENCH_APK` to the APK
path and run `android/test/workbench_list_search.py`, `workbench_queue_tray.py`,
`workbench_question_card.py` and `workbench_group_history.py` with Python.
The mobile fixtures read only the archive. The desktop fixtures continue
to use the desktop checkout. These browser tests use simulated messages.

The phone's installed production APK is signed with the private release keystore. A
debug APK must not be installed over it because Android will reject the signature.
Keep the keystore outside this repository and provide these environment variables
only in the release build environment:

```powershell
$env:FENGZHU_RELEASE_STORE = 'C:\path\to\fengzhu-release.jks'
$env:FENGZHU_RELEASE_STORE_PASSWORD = '...'
$env:FENGZHU_RELEASE_KEY_PASSWORD = '...'
./gradlew.bat clean assembleRelease
```

`node ops/build-android-release.js` does the same from the repository root, reading
the keystore and its passwords from the git-ignored `.secrets/` folder (see the
script's header).

A signed release also needs `android/khlink-official.properties`, the official
service's relay, account login and update key; the build stops without it. A
build of your own without the official update key should drop `updatePublicKey`
from that file, or the app offers official updates it cannot install.

When those variables are absent, `assembleRelease` remains a valid unsigned build
for CI checks, while `assembleDebug` uses the normal debug key. Never uninstall a
production APK just to install a debug build: uninstalling removes the app's local
pairing and encrypted history.
