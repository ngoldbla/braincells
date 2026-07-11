# TestFlight (Mac App Store) release

TestFlight for macOS only accepts Mac App Store builds, so this flow is separate
from the unsigned DMG/NSIS/AppImage releases (`pnpm electron:build`).

## Automated publishing (CI)

`.github/workflows/testflight.yml` runs the whole flow below on every push to
`main`: it imports the signing certs into an ephemeral keychain, restores the
provisioning profile, builds the MAS `.pkg` with `electron-builder --mac mas`,
stamps `CFBundleVersion` with the GitHub run number (unique per upload, never
committed back), and uploads to App Store Connect with `altool`. Internal
testers get each build automatically; nothing is ever submitted for public
review. It also runs on demand via **Actions → TestFlight (macOS) → Run
workflow**, with a `validate_only` toggle that validates the package without
consuming a TestFlight build.

The workflow hardcodes no Apple identifiers — signing identities and the
provisioning-profile path come from `electron-builder.yml` — and reads every
credential from repo secrets:

| Secret | What it is |
|---|---|
| `ASC_API_KEY_ID` / `ASC_API_ISSUER_ID` | App Store Connect API key ID + issuer ID |
| `ASC_API_KEY_P8` | the `.p8` key, base64-encoded |
| `APPLE_DISTRIBUTION_CERT_P12` | *Apple Distribution* cert + key, base64 of the `.p12` |
| `APPLE_INSTALLER_CERT_P12` | *3rd Party Mac Developer Installer* cert + key, base64 of the `.p12` |
| `APPLE_CERT_PASSWORD` | the `.p12` export password |
| `APPLE_PROVISIONING_PROFILE_BASE64` | `electron/embedded.provisionprofile`, base64-encoded |
| `KEYCHAIN_PASSWORD` | any random string for the ephemeral CI keychain |

The manual steps below remain the fallback (and the reference for what CI does).

## One-time setup (already done)

- **Bundle ID** `com.braincells.desktop` registered under Aquilops LLC
  (team `XC6FN96MA8`) at developer.apple.com.
- **App record** "Brain Cells: AI Spreadsheet" (Apple ID `6789801384`,
  SKU `braincells-mac`) in App Store Connect. The plain name "Brain Cells" is
  taken by another account; file a trademark claim with Apple to contest it.
- **Certificates** in the login keychain:
  - `Apple Distribution: Aquilops LLC (XC6FN96MA8)` — signs the .app
  - `3rd Party Mac Developer Installer: Aquilops LLC (XC6FN96MA8)` — signs the .pkg
- **Provisioning profile** "Brain Cells Mac App Store" saved (gitignored) to
  `electron/embedded.provisionprofile`. Regenerate at developer.apple.com →
  Profiles if it expires (expiry: 2027-07-11).
- **Entitlements** in `electron/entitlements.mas.plist` (App Sandbox + network
  client/server for the embedded localhost site + WebLLM downloads, user-selected
  and Downloads file access) and `electron/entitlements.mas.inherit.plist` for
  Electron helper processes.

## Cutting a build

1. Bump `version` in `package.json` (CFBundleShortVersionString and
   CFBundleVersion both come from it; App Store Connect requires each uploaded
   build's version to be new).
2. Build the signed .pkg:

   ```sh
   pnpm electron:build:mas
   ```

3. Upload to App Store Connect. Use an App Store Connect API key (App Manager
   role); the `.p8` goes in `~/.appstoreconnect/private_keys/`, and the key ID
   and issuer ID come from App Store Connect → Users and Access → Integrations:

   ```sh
   xcrun altool --upload-app -t macos \
     -f release/mas-arm64/*.pkg \
     --apiKey <KEY_ID> \
     --apiIssuer <ISSUER_ID>
   ```

4. Wait ~5–30 min for processing, then assign the build to the
   **External Testers** beta group in App Store Connect → TestFlight. The first
   build (and any build with significant changes) goes through Beta App Review
   before external testers receive invites.

## Notes

- The MAS build is arm64-only. Add `--x64` / universal targets to
  `electron-builder.yml` if Intel testers appear.
- `ITSAppUsesNonExemptEncryption=false` is set in `electron-builder.yml`
  (`extendInfo`), so no export-compliance question per upload.

## Gotchas (learned the hard way)

- **Profile must be a *Mac* App Store profile.** On the Developer portal choose
  Distribution → **Mac App Store Connect** (not the generic "App Store Connect",
  which yields an iOS `.mobileprovision` and fails validation with 90282).
- **The profile's certificate must match the signing certificate.** The profile
  embeds one specific "Apple Distribution" cert; the app (and all its helpers)
  must be signed with that same cert or upload processing fails with 90284.
- **Strip quarantine before packaging.** A profile downloaded via a browser
  carries `com.apple.quarantine`; if it survives into the bundle, processing
  fails with 91109 ("Invalid package contents"). Run
  `xattr -cr "release/mas-arm64/Brain Cells.app"` before `productbuild`.
- The installer `.pkg` is signed with a **"3rd Party Mac Developer Installer"**
  cert — a different cert from the app's "Apple Distribution" cert. Make sure it
  isn't revoked (`altool` reports 90721 if it is).
