// 外部 URL 探测安全校验：防止搜索源返回内网/回环地址导致插件后端被用于 SSRF。
// 纯函数、无运行时依赖，便于单测与 QuickJS 沙盒复用。

/** 判断主机名是否属于回环、私网、链路本地、组播或内部域名。 */
export function isPrivateOrLocalHost(rawHost: string): boolean {
  const host = String(rawHost || '').trim().toLowerCase().replace(/^\[|\]$/g, '').replace(/\.$/, '');
  if (!host) return true;
  if (
    host === 'localhost' ||
    host.endsWith('.localhost') ||
    host.endsWith('.local') ||
    host === 'host.docker.internal' ||
    host === 'metadata.google.internal'
  ) {
    return true;
  }
  // 单标签主机名通常解析到内网（如 router / nas），按不安全处理
  if (!host.includes('.') && !host.includes(':')) return true;

  // URL 解析后可能保留十进制/十六进制整数形式的主机名，保守拒绝
  if (/^\d+$/.test(host)) return true;

  const ipv4 = host.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (ipv4) {
    const octets = ipv4.slice(1).map(Number);
    if (octets.some(n => n < 0 || n > 255)) return true;
    const [a, b, c] = octets;
    if (a === 0 || a === 10 || a === 127) return true;                 // 本机 / 私网
    if (a === 169 && b === 254) return true;                           // link-local / metadata
    if (a === 172 && b >= 16 && b <= 31) return true;                  // 172.16/12
    if (a === 192 && b === 168) return true;                           // 192.168/16
    if (a === 100 && b >= 64 && b <= 127) return true;                 // CGNAT 100.64/10（含 Tailscale IPv4 100.64/10）
    if (a === 192 && b === 0 && (c === 0 || c === 2)) return true;     // 192.0.0/24, 192.0.2/24
    if (a === 198 && (b === 18 || b === 19)) return true;              // 198.18/15
    if (a === 198 && b === 51 && c === 100) return true;               // 198.51.100/24
    if (a === 203 && b === 0 && c === 113) return true;                // 203.0.113/24
    if (a >= 224) return true;                                         // 组播与保留地址
    return false;
  }

  if (host.includes(':')) {
    if (host === '::' || host === '::1') return true;
    if (host === '0:0:0:0:0:0:0:0' || host === '0:0:0:0:0:0:0:1') return true;
    if (/^::ffff:/i.test(host)) return true;                           // IPv4-mapped IPv6
    const first = host.split(':')[0];
    if (/^f[cd]/i.test(first)) return true;                            // fc00::/7 唯一本地地址
    if (/^fe[89ab]/i.test(first)) return true;                         // fe80::/10 链路本地
    if (/^ff/i.test(first)) return true;                               // ff00::/8 组播
    return false;
  }

  return false;
}

/** 外部直链健康探测仅允许公网 http/https URL。 */
export function isSafeExternalProbeUrl(rawUrl: string): boolean {
  const raw = String(rawUrl || '').trim();
  if (!/^https?:\/\//i.test(raw)) return false;
  try {
    const parsed = new URL(raw);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return false;
    if (parsed.username || parsed.password) return false;
    return !isPrivateOrLocalHost(parsed.hostname);
  } catch {
    return false;
  }
}
