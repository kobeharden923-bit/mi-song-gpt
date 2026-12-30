import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import test from 'node:test';

const require = createRequire(import.meta.url);
const ts = require('typescript');

function loadSource(path) {
  const source = readFileSync(new URL(path, import.meta.url), 'utf8');
  const { outputText } = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
  });
  const exports = {};
  new Function('require', 'exports', outputText)(name => { throw new Error(`unexpected dependency: ${name}`); }, exports);
  return exports;
}

const { isSafeExternalProbeUrl } = loadSource('../src/utils/url_guard.ts');

for (const url of [
  'http://127.0.0.1:58091/api/v1/health',
  'http://127.1.2.3/x',
  'http://localhost/x',
  'http://foo.localhost/x',
  'http://router/x',
  'http://nas.local/x',
  'http://10.0.0.1/x',
  'http://172.16.0.1/x',
  'http://172.31.255.254/x',
  'http://192.168.1.10/x',
  'http://169.254.169.254/latest/meta-data/',
  'http://0.0.0.0/x',
  'http://100.64.0.1/x',
  'http://100.64.0.5/x',
  'http://100.100.100.100/x',
  'http://[::1]/x',
  'http://[fd7a:115c:a1e0::1]/x',
  'http://[::ffff:127.0.0.1]/x',
  'http://[fc00::1]/x',
  'http://[fe80::1]/x',
  'http://2130706433/x',
  'http://user:pass@example.com/x',
  'ftp://example.com/x',
  'file:///etc/passwd',
]) {
  test(`rejects unsafe probe URL: ${url}`, () => {
    assert.equal(isSafeExternalProbeUrl(url), false);
  });
}

for (const url of [
  'https://example.com/audio.mp3',
  'http://8.8.8.8/audio',
  'https://cdn.example.com/path/to/song.webm?x=1',
  'http://[2001:4860:4860::8888]/x',
]) {
  test(`allows public probe URL: ${url}`, () => {
    assert.equal(isSafeExternalProbeUrl(url), true);
  });
}
