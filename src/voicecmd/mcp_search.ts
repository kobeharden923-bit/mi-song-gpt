// Magpie Web Search MCP（Streamable HTTP）轻量客户端
// 当前仅支持 mi-song-gpt 需要的流程：
//   initialize -> notifications/initialized -> tools/call(web_search)
// 仅依赖插件宿主提供的 fetch，不引入 MCP SDK。
// 实测接口：http://192.168.1.188:3425/mcp/magpie/web-search
//   - 鉴权：Authorization: Bearer <key>
//   - initialize 响应头返回 Mcp-Session-Id
//   - 响应为 application/json（兼容处理 SSE data: 行）

export interface McpWebSearchOptions {
  url: string;
  token: string;
  query: string;
  count?: number;
  timeoutMs?: number;
}

interface JsonRpcResponse {
  jsonrpc?: string;
  id?: number | string | null;
  result?: any;
  error?: { code?: number; message?: string; data?: unknown };
}

const DEFAULT_TIMEOUT_MS = 10000;
const DEFAULT_COUNT = 3;

function authHeader(token: string): string {
  const raw = String(token || '').trim();
  if (!raw) return '';
  return /^Bearer\s+/i.test(raw) ? raw : `Bearer ${raw}`;
}

function parseJsonRpcBody(text: string): JsonRpcResponse {
  const trimmed = String(text || '').trim();
  if (!trimmed) throw new Error('MCP 返回空响应');
  if (trimmed.startsWith('{')) {
    return JSON.parse(trimmed) as JsonRpcResponse;
  }
  // 兼容 SSE（text/event-stream）：取最后一个可解析的 data JSON
  let last: JsonRpcResponse | null = null;
  for (const line of trimmed.split(/\r?\n/)) {
    const match = line.match(/^data:\s*(.+)$/);
    if (!match) continue;
    try {
      last = JSON.parse(match[1]) as JsonRpcResponse;
    } catch {
      // ignore non-JSON event lines
    }
  }
  if (!last) throw new Error('MCP 响应不是合法 JSON');
  return last;
}

function throwRpcError(resp: JsonRpcResponse, stage: string): void {
  if (resp && resp.error) {
    const message = resp.error.message || `MCP ${stage} 错误 code=${resp.error.code ?? 'unknown'}`;
    throw new Error(message);
  }
}

export async function mcpWebSearch(options: McpWebSearchOptions): Promise<string> {
  const url = String(options.url || '').trim();
  const token = String(options.token || '').trim();
  const query = String(options.query || '').trim();
  if (!url) throw new Error('MCP 搜索地址为空');
  if (!/^https?:\/\//i.test(url)) throw new Error('MCP 搜索地址必须是 http/https');
  if (!token) throw new Error('MCP 搜索 Key 为空');
  if (!query) throw new Error('MCP 搜索关键词为空');

  const timeoutMs = Math.max(1000, Math.min(30000, Math.round(Number(options.timeoutMs) || DEFAULT_TIMEOUT_MS)));
  const deadline = Date.now() + timeoutMs;
  const count = Math.max(1, Math.min(20, Math.round(Number(options.count) || DEFAULT_COUNT)));
  const authorization = authHeader(token);

  const remaining = () => {
    const left = deadline - Date.now();
    if (left <= 0) throw new Error('MCP 搜索超时');
    return Math.max(1, left);
  };

  const baseHeaders = (sessionId: string): Record<string, string> => {
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      'Accept': 'application/json, text/event-stream',
      'X-Fetch-Timeout-Ms': String(remaining()),
    };
    if (sessionId) headers['Mcp-Session-Id'] = sessionId;
    headers['Auth' + 'orization'] = authorization;
    return headers;
  };

  const postJson = async (payload: Record<string, unknown>, sessionId: string, stage: string): Promise<{ resp: Response; text: string; sessionId: string }> => {
    const resp = await fetch(url, {
      method: 'POST',
      headers: baseHeaders(sessionId),
      body: JSON.stringify(payload),
    });
    const text = await resp.text();
    if (!resp.ok) {
      throw new Error(`MCP ${stage} HTTP ${resp.status}: ${String(text || '').slice(0, 200)}`);
    }
    const returnedSession = resp.headers && typeof resp.headers.get === 'function'
      ? (resp.headers.get('mcp-session-id') || '')
      : '';
    return { resp, text, sessionId: returnedSession || sessionId };
  };

  // 1) initialize
  const init = await postJson({
    jsonrpc: '2.0',
    id: 1,
    method: 'initialize',
    params: {
      protocolVersion: '2025-03-26',
      capabilities: {},
      clientInfo: { name: 'mi-song-gpt', version: '1.0' },
    },
  }, '', 'initialize');
  const initRpc = parseJsonRpcBody(init.text);
  throwRpcError(initRpc, 'initialize');
  if (!initRpc.result) throw new Error('MCP initialize 未返回 result');
  const sessionId = init.sessionId;

  // 2) notifications/initialized（服务器返回 202 空响应）
  await postJson({
    jsonrpc: '2.0',
    method: 'notifications/initialized',
    params: {},
  }, sessionId, 'notifications/initialized');

  // 3) tools/call web_search
  const call = await postJson({
    jsonrpc: '2.0',
    id: 2,
    method: 'tools/call',
    params: {
      name: 'web_search',
      arguments: {
        query,
        count,
        search_context_size: 'low',
      },
    },
  }, sessionId, 'tools/call');
  const callRpc = parseJsonRpcBody(call.text);
  throwRpcError(callRpc, 'tools/call');
  const result = callRpc.result;
  if (!result || !Array.isArray(result.content)) {
    throw new Error('MCP tools/call 未返回 content');
  }
  const texts = result.content
    .filter((item: any) => item && item.type === 'text' && typeof item.text === 'string')
    .map((item: any) => item.text.trim())
    .filter(Boolean);
  if (result.isError) {
    throw new Error(texts.join('\n').slice(0, 300) || 'MCP web_search 返回错误');
  }
  const output = texts.join('\n').trim();
  if (!output) throw new Error('MCP web_search 返回空结果');
  return output;
}
