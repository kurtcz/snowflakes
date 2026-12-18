# Building, publishing and deploying

How each platform is built and shipped. Prerequisites and dev commands are in
the README (Native apps). Run everything from the repo root.

The code lives on GitHub at `kurtcz/snowflakes` (`origin`); push `main` there with
`git push origin main`. Pushing publishes nothing: each platform below is built and
shipped by hand.

**One build at a time.** Every build below writes the web part of the app to
`dist/` (Tauri runs `npm run build` first). Two builds at once can put a
half-built page into an app.

`npm run build` type-checks first (`tsc --noEmit`). If an unrelated
work-in-progress error blocks it, `-c '{"build":{"beforeBuildCommand":"npx vite build"}}'`
on a `tauri … build` skips the check for that run.

`npm run build` then runs `scripts/pregen.mjs`, which grows the pictures the
app ships in `public/pregen/` (the morphology map's whole-diagram tiles and the
puzzle's region pictures) in headless Chrome. Only missing or changed ones grow:
a few seconds normally, about 10 minutes when everything regrows (after a change
to the shape ladder, or a bump of `TILE_VERSION` / `THUMB_VERSION`). Commit
`public/pregen/` with the change that regrew it. `PREGEN=0` skips the step;
`CHROME=<path>` picks the browser; `npm run pregen` runs it alone.

Finished builds go to `release/<version>/` (gitignored), e.g. `release/0.1.0/`.
The version comes from `version` in `src-tauri/tauri.conf.json`; bump it there
before a store upload.

## Web (Cloudflare Pages)

Project `snowflakes` on Cloudflare Pages, live at https://snowflakes-4pl.pages.dev.
Direct upload with wrangler (Pages has no git integration: pushing to GitHub does not deploy):

```bash
npm run build
npx --yes wrangler@4 pages deploy dist --project-name snowflakes --branch main
```

`--branch main` makes it the production deployment; the command also prints a
per-deployment URL (`https://<hash>.snowflakes-4pl.pages.dev`). Wrangler is
already logged in on this Mac (`npx wrangler login` if not).

Check it is live: the main script named in the live `index.html` should match
the one in `dist/index.html`:

```bash
curl -s https://snowflakes-4pl.pages.dev/ | grep -o 'assets/index-[^"]*\.js'
```

The site is a PWA with a service worker: phones that installed it, or opened it
before, may need one or two reloads before they get the new version.

## iOS (App Store Connect IPA)

Team `9C7QRTBTDQ` (set as `DEVELOPMENT_TEAM` in
`src-tauri/gen/apple/snowflakes.xcodeproj`), bundle id from `identifier` in
`tauri.conf.json`.

```bash
APPLE_DEVELOPMENT_TEAM=9C7QRTBTDQ npx tauri ios build --export-method app-store-connect
cp src-tauri/gen/apple/build/arm64/Snowflakes.ipa release/<version>/Snowflakes_<version>.ipa
```

Upload the IPA with Transporter (or Xcode's Organizer). Dev on a simulator or a
connected phone: `npx tauri ios dev "iPhone 17 Pro"`.

## macOS (DMG, Developer ID)

Apple Silicon only (the only Mac Rust target installed; add
`x86_64-apple-darwin` with rustup and pass `--target universal-apple-darwin`
for a universal build).

```bash
APPLE_SIGNING_IDENTITY="Developer ID Application: Tomas Nemec (9C7QRTBTDQ)" npx tauri build
R=release/<version>
cp src-tauri/target/release/bundle/dmg/Snowflakes_<version>_aarch64.dmg $R/
ditto -c -k --keepParent src-tauri/target/release/bundle/macos/Snowflakes.app $R/Snowflakes_<version>_aarch64.app.zip
codesign -dv src-tauri/target/release/bundle/macos/Snowflakes.app 2>&1 | grep -E "Authority=Dev|TeamIdentifier"
```

The build is signed but **not notarized**. Notarizing needs Apple ID
credentials, so the owner runs it (or sets `APPLE_ID`, `APPLE_PASSWORD` (an
app-specific password) and `APPLE_TEAM_ID` for `tauri build` to do it).

## Android (signed APK + AAB)

Release signing reads `src-tauri/gen/android/keystore.properties` (gitignored;
see `app/build.gradle.kts`): `storeFile`, `keyAlias`, and `password` (used for
both the store and the key). Without that file the release build is unsigned.
The keystore is `~/Keystore/kurt/kurt.keystore`, key alias `kurt`; back it up,
as updates on Google Play must be signed with the same key.
The owner types the password into that file; it never goes through Claude.

Environment (in the README too): `ANDROID_HOME`, `NDK_HOME`
(`$ANDROID_HOME/ndk/29.0.14206865`), `JAVA_HOME` (JDK 21), and cargo on `PATH`.
The login shell does not add `~/.cargo/bin`, so prefix it if `cargo` is not
found:

```bash
PATH="$HOME/.cargo/bin:$PATH" npx tauri android build
cp src-tauri/gen/android/app/build/outputs/apk/universal/release/app-universal-release.apk release/<version>/Snowflakes_<version>.apk
cp src-tauri/gen/android/app/build/outputs/bundle/universalRelease/app-universal-release.aab release/<version>/Snowflakes_<version>.aab
```

The AAB is for Google Play, the APK for installing directly. Check the APK's
signature with `$ANDROID_HOME/build-tools/<version>/apksigner verify --print-certs <apk>`.

A quick debug build for a USB-connected phone (`adb devices -l`):

```bash
npx tauri android build --debug --apk --target aarch64
adb install -r src-tauri/gen/android/app/build/outputs/apk/universal/debug/app-universal-debug.apk
adb shell monkey -p com.snowflakes.generator.debug -c android.intent.category.LAUNCHER 1
```

The debug app has the `.debug` id suffix, so it installs beside the release app.

## Windows (GitHub Actions)

There is no Windows toolchain on the Mac: `.github/workflows/windows.yml` builds
on a Windows runner, run by hand (about 10 minutes):

```bash
gh workflow run windows.yml --ref main
gh run list --workflow windows.yml --limit 1
gh run download <run id> -n snowflakes-windows -D release/<version>/windows
```

It returns the NSIS installer (`Snowflakes_<version>_x64-setup.exe`) and the bare
`snowflakes.exe`, which runs without installing (Windows 10/11 have WebView2).
Neither is code-signed, so SmartScreen warns on first run.

## itch.io

itch.io serves the web build from a frame on its own domain, so it needs
relative paths, and its share links should point at the public site:

```bash
VITE_PUBLIC_URL=https://snowflakes-4pl.pages.dev npm run build -- --base ./ --outDir release/itch/web --emptyOutDir
(cd release/itch/web && rm -f ../snowflakes-web.zip && zip -qr ../snowflakes-web.zip .)
```

Upload the zip as an HTML project ("played in the browser"), plus the desktop and
Android downloads: the universal Mac DMG
(`npx tauri build --target universal-apple-darwin`, signed as under macOS; it
needs `rustup target add x86_64-apple-darwin` once, and notarizing before
upload), the Windows files above, and the Android APK. iOS cannot be sideloaded,
so it stays on the App Store. Cover pictures are 630×500 (1260×1000 for sharp
screens).

## Before a public release

- `identifier` in `tauri.conf.json` (`com.snowflakes.generator`) is a placeholder.
- Set `VITE_PUBLIC_URL=https://snowflakes-4pl.pages.dev` (or the final domain)
  for the native builds, so Share from the apps sends a link that opens in a
  browser.
