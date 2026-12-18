# Releasing DevBrowser

Nothing here has been run yet: no tag or GitHub Release exists, and the Windows build has not been verified by the owner. Do the steps in order and report problems.

## 1. Version bump

1. Edit `version` in `package.json` (semver, e.g. `0.1.0` to `0.2.0`) and run `npm install --package-lock-only` so `package-lock.json` matches.
2. Run `npm run typecheck && npm test && xvfb-run -a npm run test:e2e` (on Windows: `npm run test:e2e`).
3. Commit: `git commit -am "Release 0.2.0"`.

## 2. Build

- CI: run the "Build Windows" workflow (Actions, Run workflow) or push to main. Download the `devbrowser-windows-x64` artifact (kept 14 days). It holds `DevBrowser-Setup-<v>-x64.exe`, `DevBrowser-<v>-x64-portable.exe`, `latest.yml` and the `.blockmap`.
- Local, on Windows: `npm ci && npm run dist:win`; output is in `release/`.
- Install the artifact on a clean Windows VM and follow docs/TESTING-WINDOWS.md, Phase 6, before publishing.

## 3. Signing (optional now, recommended before public release)

Builds are unsigned by default (SmartScreen warns; auto-update has no publisher check). Nothing secret is in the repo. To sign, add GitHub repository secrets; the workflow detects them:

- Certificate (OV/EV `.pfx`): `CSC_LINK` (base64 of the pfx or a URL), `CSC_KEY_PASSWORD`, and `WIN_PUBLISHER_NAME` (the certificate's subject name exactly). Uses `electron-builder.signed-cert.yml`.
- Azure Trusted Signing: `AZURE_TENANT_ID`, `AZURE_CLIENT_ID`, `AZURE_CLIENT_SECRET`, `AZURE_ENDPOINT`, `AZURE_CERTIFICATE_PROFILE_NAME`, `AZURE_CODE_SIGNING_ACCOUNT_NAME`, `WIN_PUBLISHER_NAME`. Uses `electron-builder.signed-azure.yml`.

Both signed configs set `verifyUpdateCodeSignature: true`, so installed copies then refuse updates not signed by that publisher. Switching from unsigned to signed: installed unsigned copies cannot verify the new publisher, so ship one transition release and tell users to reinstall. An EV certificate removes the SmartScreen warning immediately; OV builds reputation over time.

## 4. Tag and publish (manual, owner only)

1. `git tag v0.2.0 && git push origin main v0.2.0`.
2. On GitHub, create a Release for `v0.2.0` (not a draft, not a pre-release) and upload the installer exe, the portable exe, `latest.yml` and the `.blockmap` from the artifact. The file names must match the ones inside `latest.yml`.

## 5. How auto-update finds a release

The app (packaged builds only) asks the GitHub provider for the latest non-prerelease release of `uzwebdev5/devbrowser`, reads `latest.yml`, and compares its version with the running one. If it is newer, About (`devbrowser://settings/about`) and the app menu show "Update available". The user presses Download, then "Restart to update". If there are no releases or no `latest.yml`, the page says there are no releases yet; automatic check failures stay silent. A private repository needs a token and will not work for ordinary users: keep the repository public or host the feed elsewhere (change `publish` in `electron-builder.yml`).

## 6. Smoke checks that CI runs

`scripts/verify-fuses.mjs <exe>` and `scripts/smoke-packaged.mjs <exe>` (the packaged app starts, writes `smoke-ok.json` and exits, test control port stays closed).
