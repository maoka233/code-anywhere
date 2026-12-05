#!/usr/bin/env node
/** Install a checksum-verified official agy without editing shell profiles.
 * Existing installations are never overwritten. Run on the Mac host. */
import {createHash} from 'node:crypto';
import {execFileSync} from 'node:child_process';
import {existsSync, mkdirSync, mkdtempSync, readFileSync, chmodSync, renameSync, rmSync, symlinkSync} from 'node:fs';
import {homedir, platform, arch} from 'node:os';
import {join} from 'node:path';
if (platform() !== 'darwin' || arch() !== 'arm64') throw Error('This installer is pinned to the Mac arm64 host.');
const bin = join(homedir(), '.local/bin/agy');
if (existsSync(bin)) {
  console.log('Existing agy preserved:', bin);
  console.log(execFileSync(bin, ['--version'], {encoding:'utf8', timeout:15000}).trim());
  process.exit(0);
}
const root = join(homedir(), '.local/share/pi-anywhere/engines');
mkdirSync(root, {recursive:true, mode:0o700});
const stage = mkdtempSync(join(root, '.agy-install-'));
try {
  const manifestPath = join(stage, 'manifest.json');
  execFileSync('/usr/bin/curl', ['-4','-fLsS','--connect-timeout','15','--max-time','45',
    'https://antigravity-cli-auto-updater-974169037036.us-central1.run.app/manifests/darwin_arm64.json','-o',manifestPath], {stdio:'inherit'});
  const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
  const url = new URL(manifest.url);
  if (url.protocol !== 'https:' || url.hostname !== 'storage.googleapis.com' || !url.pathname.startsWith('/antigravity-public/antigravity-cli/') || !/^\d+\.\d+\.\d+$/.test(manifest.version) || !/^[a-f0-9]{128}$/.test(manifest.sha512)) throw Error('Unexpected official manifest shape.');
  const archive = join(stage, 'release.tar.gz');
  console.log('Downloading official agy', manifest.version);
  execFileSync('/usr/bin/curl', ['-4','-fLsS','--connect-timeout','15','--max-time','180',manifest.url,'-o',archive], {stdio:'inherit'});
  if (createHash('sha512').update(readFileSync(archive)).digest('hex') !== manifest.sha512) throw Error('Official SHA-512 verification failed.');
  execFileSync('/usr/bin/tar', ['-xzf',archive,'-C',stage,'antigravity'], {stdio:'inherit'});
  const executable = join(stage, 'antigravity'); chmodSync(executable, 0o755);
  const version = execFileSync(executable, ['--version'], {encoding:'utf8',timeout:15000}).trim();
  if (!version.includes(manifest.version)) throw Error('Executable and manifest versions differ.');
  rmSync(archive);
  renameSync(executable,join(stage,'agy'));
  const target = join(root, 'agy-'+manifest.version);
  if (existsSync(target)) throw Error('Managed version directory already exists; refusing to overwrite.');
  renameSync(stage,target);
  mkdirSync(join(homedir(),'.local/bin'),{recursive:true});
  symlinkSync(join(target,'agy'),bin);
  console.log('Installed:',bin,'→',join(target,'agy'));
  console.log('Verified:',version,'SHA-512:',manifest.sha512);
} finally {
  if (existsSync(stage)) rmSync(stage,{recursive:true,force:true});
}
