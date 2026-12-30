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

const { mcpWebSearch } = loadSource('../src/voicecmd/mcp_search.ts');

test('mcpWebSearch performs initialize, initialized notification and tools/call', async t => {
  const requests = [];
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    const body = JSON.parse(options.body);
    requests.push({ url, options, body });
    const headers = { get: name => name.toLowerCase() === 'mcp-session-id' ? 'session-123' : '' };
    if (body.method === 'initialize') {
      return { ok: true, status: 200, headers, text: async () => JSON.stringify({ jsonrpc: '2.0', id: 1, result: { protocolVersion: '2025-03-26' } }) };
    }
    if (body.method === 'notifications/initialized') {
      return { ok: true, status: 202, headers, text: async () => '' };
    }
    if (body.method === 'tools/call') {
      return { ok: true, status: 200, headers, text: async () => JSON.stringify({
        jsonrpc: '2.0', id: 2, result: { content: [{ type: 'text', text: '结果一\n结果二' }], isError: false },
      }) };
    }
    throw new Error('unexpected method ' + body.method);
  });
  const result = await mcpWebSearch({ url: 'http://192.168.1.188:3425/mcp/magpie/web-search', token: 'raw-key', query: '测试', count: 2 });
  assert.equal(result, '结果一\n结果二');
  assert.equal(requests.length, 3);
  assert.equal(requests[0].url, 'http://192.168.1.188:3425/mcp/magpie/web-search');
  assert.equal(requests[0].options.headers.Authorization, 'Bearer raw-key');
  assert.equal(requests[0].body.method, 'initialize');
  assert.equal(requests[1].body.method, 'notifications/initialized');
  assert.equal(requests[1].options.headers['Mcp-Session-Id'], 'session-123');
  assert.equal(requests[2].body.method, 'tools/call');
  assert.equal(requests[2].body.params.name, 'web_search');
  assert.equal(requests[2].body.params.arguments.query, '测试');
  assert.equal(requests[2].body.params.arguments.count, 2);
  assert.equal(requests[2].body.params.arguments.search_context_size, 'low');
  assert.equal(requests[2].options.headers['Mcp-Session-Id'], 'session-123');
});

test('mcpWebSearch surfaces JSON-RPC errors and HTTP errors', async t => {
  t.mock.method(globalThis, 'fetch', async () => ({
    ok: true, status: 200, headers: { get: () => 's1' },
    text: async () => JSON.stringify({ jsonrpc: '2.0', id: 1, error: { message: 'bad token' } }),
  }));
  await assert.rejects(() => mcpWebSearch({ url: 'http://192.168.1.188:3425/mcp/magpie/web-search', token: 'k', query: 'q' }), /bad token/);
});
