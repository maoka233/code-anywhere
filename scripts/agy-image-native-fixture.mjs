// Real agy transport probe only: synthetic images, fake key, loopback model, no app imports.
// Run: node scripts/agy-image-native-fixture.mjs [--filter=substring] [--timeout-ms=15000]
// Evidence (raw stdin/stdout/stderr/HTTP bodies) stays in a private temporary directory.
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {createHash} from 'node:crypto';
import {createServer} from 'node:http';
import {mkdtempSync, mkdirSync, writeFileSync, readFileSync, realpathSync} from 'node:fs';
import {homedir,tmpdir} from 'node:os';
import {join} from 'node:path';

const executable = (process.env.AGY_BINARY || join(homedir(), '.local', 'bin', 'agy'));
const base = realpathSync(mkdtempSync(join(tmpdir(), 'agy-image-native-')));
const timeoutMs = Number(process.argv.find(a => a.startsWith('--timeout-ms='))?.split('=')[1] || 15000);
assert(Number.isFinite(timeoutMs) && timeoutMs >= 1000 && timeoutMs <= 60000);
const filter = process.argv.find(a => a.startsWith('--filter='))?.split('=')[1];
const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');
const images = [
  {mimeType: 'image/png', data: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII='},
  {mimeType: 'image/gif', data: 'R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7'},
].map((image, i) => {
  const bytes = Buffer.from(image.data, 'base64');
  const path = join(base, `synthetic-${i}.${i ? 'gif' : 'png'}`);
  writeFileSync(path, bytes, {mode: 0o600});
  return {...image, path, length: bytes.length, sha256: sha256(bytes)};
});
const text = 'AGY_IMAGE_NATIVE_FIXTURE: reply FIXTURE_DONE; do not use tools.';
const user = message => ({event: 'user', message});
const block = image => ({type: 'image', source: {type: 'base64', media_type: image.mimeType, data: image.data}});
const urlBlock = image => ({type: 'image_url', image_url: {url: `data:${image.mimeType};base64,${image.data}`}});
const inline = image => ({inlineData: {mimeType: image.mimeType, data: image.data}});
const candidates = [
  ['text-control', user({content: text}), []],
  ['content-base64-block', user({content: [{type: 'text', text}, block(images[0])]}), [0]],
  ['content-base64-image-only', user({content: [block(images[0])]}), [0]],
  ['content-base64-multiple', user({content: [{type: 'text', text}, ...images.map(block)]}), [0, 1]],
  ['content-image-url', user({content: [{type: 'text', text}, urlBlock(images[0])]}), [0]],
  ['content-inlineData', user({content: [{text}, inline(images[0])]}), [0]],
  ['message-parts', user({content: text, parts: [{text}, inline(images[0])]}), [0]],
  ['message-images-mimeType', user({content: text, images: [{mimeType: images[0].mimeType, data: images[0].data}]}), [0]],
  ['message-images-mime_type', user({content: text, images: [{mime_type: images[0].mimeType, data: images[0].data}]}), [0]],
  ['message-images-source', user({content: text, images: [block(images[0])]}), [0]],
  ['message-images-paths', user({content: text, images: [images[0].path]}), [0]],
  ['message-image_paths', user({content: text, image_paths: [images[0].path]}), [0]],
  ['message-imagePaths', user({content: text, imagePaths: [images[0].path]}), [0]],
  ['event-images', {...user({content: text}), images: [{mimeType: images[0].mimeType, data: images[0].data}]}, [0]],
  ['event-image_paths', {...user({content: text}), image_paths: [images[0].path]}, [0]],
  ['event-imagePaths', {...user({content: text}), imagePaths: [images[0].path]}, [0]],
  ['message-attachments', user({content: text, attachments: [{mimeType: images[0].mimeType, data: images[0].data}]}), [0]],
  ['message-images-only', user({content: '', images: [{mimeType: images[0].mimeType, data: images[0].data}]}), [0]],
  ['message-images-multiple', user({content: text, images: images.map(({mimeType, data}) => ({mimeType, data}))}), [0, 1]],
];
const active = new Set();
function killGroup(child, signal) {
  if (!child.pid) return;
  try { process.kill(-child.pid, signal); } catch (error) { if (error.code !== 'ESRCH') throw error; }
}
async function run(args, cwd, env, input = '') {
  const child = spawn(executable, args, {cwd, env, detached: true, stdio: ['pipe', 'pipe', 'pipe']});
  active.add(child);
  let stdout = '', stderr = '', timedOut = false, spawnError;
  child.stdout.on('data', b => { stdout += b; });
  child.stderr.on('data', b => { stderr += b; });
  child.stdin.on('error', () => {});
  child.on('error', error => { spawnError = String(error); });
  const timer = setTimeout(() => { timedOut = true; killGroup(child, 'SIGTERM'); }, timeoutMs);
  const hardTimer = setTimeout(() => killGroup(child, 'SIGKILL'), timeoutMs + 1000);
  child.stdin.end(input);
  return await new Promise(resolve => child.on('close', (code, signal) => {
    clearTimeout(timer); clearTimeout(hardTimer);
    // Also reap descendants if the CLI exited before its process group did.
    killGroup(child, 'SIGKILL'); active.delete(child);
    resolve({code, signal, timedOut, spawnError, stdout, stderr});
  }));
}
function environment(home, endpoint) {
  return {HOME: home, PATH: '/usr/bin:/bin:/usr/sbin:/sbin', TMPDIR: base,
    XDG_CONFIG_HOME: join(home, '.config'), XDG_CACHE_HOME: join(home, '.cache'),
    LANG: 'en_US.UTF-8', TERM: 'dumb', NO_COLOR: '1', CI: '1',
    GEMINI_API_KEY: 'fixture-not-a-real-key', GOOGLE_GEMINI_BASE_URL: endpoint,
    // Any HTTP client respecting proxies must not reach a remote service.
    HTTP_PROXY: 'http://127.0.0.1:1', HTTPS_PROXY: 'http://127.0.0.1:1', ALL_PROXY: 'http://127.0.0.1:1',
    http_proxy: 'http://127.0.0.1:1', https_proxy: 'http://127.0.0.1:1', all_proxy: 'http://127.0.0.1:1',
    NO_PROXY: 'localhost,127.0.0.1,::1', no_proxy: 'localhost,127.0.0.1,::1'};
}
function setup(name) {
  const dir = join(base, name), home = join(dir, 'home'), cwd = join(dir, 'project');
  mkdirSync(join(home, '.gemini/antigravity-cli'), {recursive: true}); mkdirSync(cwd);
  writeFileSync(join(home, '.gemini/antigravity-cli/settings.json'), JSON.stringify({modelProvider: 'gemini'}));
  return {home, cwd};
}
let requests = [];
const server = createServer(async (req, res) => {
  try {
    let raw = ''; for await (const chunk of req) raw += chunk;
    requests.push({method: req.method, url: req.url, raw, body: JSON.parse(raw || '{}')});
    const result = {candidates: [{content: {role: 'model', parts: [{text: 'FIXTURE_DONE'}]}, finishReason: 'STOP', index: 0}], usageMetadata: {promptTokenCount: 12, candidatesTokenCount: 5, totalTokenCount: 17}};
    res.writeHead(200, {'Content-Type': 'text/event-stream'});
    res.end(`data: ${JSON.stringify(result)}\n\n`);
  } catch (error) { res.writeHead(400); res.end(String(error)); }
});
function receivedImages(value, path = '$', found = []) {
  if (!value || typeof value !== 'object') return found;
  for (const [key, child] of Object.entries(value)) {
    if ((key === 'inlineData' || key === 'inline_data') && child?.data) {
      const bytes = Buffer.from(child.data, 'base64');
      found.push({path: `${path}.${key}`, mimeType: child.mimeType ?? child.mime_type,
        data: child.data, length: bytes.length, sha256: sha256(bytes)});
    }
    receivedImages(child, `${path}.${key}`, found);
  }
  return found;
}
const evidence = {executable, executableRealPath: realpathSync(executable), executableSha256: sha256(readFileSync(executable)),
  createdAt: new Date().toISOString(), timeoutMs, images, results: [], boundary: 'Local fake upstream only; matching MIME and exact decoded image bytes required. No real model or image understanding tested.'};
const evidencePath = join(base, 'evidence.json');
const save = () => writeFileSync(evidencePath, JSON.stringify(evidence, null, 2), {mode: 0o600});
for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => {
  for (const child of active) killGroup(child, 'SIGKILL'); save(); server.closeAllConnections(); server.close(); process.exit(128 + (signal === 'SIGINT' ? 2 : 15));
});
try {
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const endpoint = `http://127.0.0.1:${server.address().port}`;
  const versionDir = setup('version');
  evidence.version = await run(['--version'], versionDir.cwd, environment(versionDir.home, endpoint));
  assert.equal(evidence.version.code, 0); assert.match(evidence.version.stdout, /\b1\.3\.0\b/);
  console.log('VERSION', evidence.version.stdout.trim());
  for (const [name, input, expected] of candidates.filter(c => c[0] === 'text-control' || !filter || c[0].includes(filter))) {
    requests = [];
    const {home, cwd} = setup(name);
    const exit = await run(['--input-format', 'stream-json', '--output-format', 'stream-json', '--print-timeout', '10s'], cwd, environment(home, endpoint), JSON.stringify(input) + '\n');
    const observed = requests.flatMap((request, i) => receivedImages(request.body, `$requests[${i}]`));
    let imageAssertion = null;
    if (expected.length) {
      try {
        // Require all expected images in ONE actual request, not across unrelated calls.
        assert(requests.some(request => {
          const parts = receivedImages(request.body);
          return expected.every(index => parts.some(part => part.mimeType === images[index].mimeType && Buffer.from(part.data, 'base64').equals(Buffer.from(images[index].data, 'base64'))));
        }), 'No single upstream request contained every expected image with exact MIME and bytes');
        imageAssertion = 'passed';
      } catch (error) { imageAssertion = error.message; }
    }
    const status = !expected.length ? 'control' : imageAssertion === 'passed' ? 'image-bytes-verified' : requests.length ? 'no-image-evidence' : 'no-upstream-request';
    const entry = {name, input, expected, status, imageAssertion, observed, requests: [...requests], exit};
    evidence.results.push(entry); save();
    console.log(JSON.stringify({name, status, requests: requests.length, observed: observed.map(({data, ...rest}) => rest), code: exit.code, timedOut: exit.timedOut, stderr: exit.stderr.slice(-300)}));
  }
  const control = evidence.results.find(r => r.name === 'text-control');
  assert.equal(control.exit.timedOut, false, 'Text control timed out');
  assert.equal(control.exit.code, 0, 'Text control failed');
  assert(control.requests.some(r => JSON.stringify(r.body).includes(text)), 'Text did not reach the upstream');
  assert(control.exit.stdout.includes('FIXTURE_DONE'), 'Fixed response did not reach CLI stdout');
  const supported = evidence.results.filter(r => r.status === 'image-bytes-verified');
  evidence.conclusion = supported.length ? `Verified image transport: ${supported.map(r => r.name).join(', ')}` : 'No tested format delivered image MIME and bytes. This is not proof that all possible native image protocols are unsupported.';
  console.log(evidence.conclusion);
  console.log('FIXTURE_COMPLETED (protocol discovery; a negative result is not image support)');
} finally {
  for (const child of active) killGroup(child, 'SIGKILL');
  server.closeAllConnections(); await new Promise(resolve => server.close(resolve));
  save(); console.log('EVIDENCE', evidencePath);
}
