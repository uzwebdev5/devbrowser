// Verifies the Electron fuses of a PACKAGED executable (docs/SECURITY-REVIEW.md). Usage:
//   node scripts/verify-fuses.mjs release/win-unpacked/DevBrowser.exe
// Exits 1 if any required fuse is not in the expected state.
import { FuseState, FuseV1Options, getCurrentFuseWire } from '@electron/fuses';

const exe = process.argv[2];
if (!exe) {
  console.error('usage: node scripts/verify-fuses.mjs <path to DevBrowser executable>');
  process.exit(2);
}
const wire = await getCurrentFuseWire(exe);
const expected = {
  [FuseV1Options.RunAsNode]: FuseState.DISABLE,
  [FuseV1Options.EnableCookieEncryption]: FuseState.ENABLE,
  [FuseV1Options.EnableNodeOptionsEnvironmentVariable]: FuseState.DISABLE,
  [FuseV1Options.EnableNodeCliInspectArguments]: FuseState.DISABLE,
  [FuseV1Options.EnableEmbeddedAsarIntegrityValidation]: FuseState.ENABLE,
  [FuseV1Options.OnlyLoadAppFromAsar]: FuseState.ENABLE,
  [FuseV1Options.GrantFileProtocolExtraPrivileges]: FuseState.DISABLE,
};
let bad = 0;
for (const [key, want] of Object.entries(expected)) {
  const got = wire[key];
  const name = FuseV1Options[key];
  const ok = got === want;
  if (!ok) bad++;
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: ${FuseState[got] ?? got} (expected ${FuseState[want]})`);
}
process.exit(bad ? 1 : 0);
