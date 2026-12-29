// MIoT 智能音箱插件 - AI 口令分析器
// 使用 LLM 泛化分析用户语音指令，提取操作类型和参数

/// <reference types="@songloft/plugin-sdk" />

import type { AIConfig, AIAnalysisResult } from '../types';
import { aiChatCompletionsUrl, isLocalPrivateEndpoint } from '../utils/ai_url';
import { requestAI } from '../utils/ai_request';
import { AI_ANALYSIS_JSON_SCHEMA, AI_RESPONSE_FORMAT, DEFAULT_AI_SYSTEM_PROMPT } from './ai_prompt';

/** 仅百炼官方端点的已知混合思考模型使用非标准参数，避免影响其它兼容接口。 */
function canDisableDashScopeThinking(endpoint: string, model: string): boolean {
  const isDashScope = /^https?:\/\/(?:dashscope(?:-intl|-us)?\.aliyuncs\.com|[a-z0-9.-]+\.maas\.aliyuncs\.com)(?::\d+)?\//i.test(endpoint);
  const hybridModel = /^qwen3\.[5-8]-(?:plus|flash)(?:-latest|-\d{4}-\d{2}-\d{2})?$/i.test(model);
  const legacyHybrid = /^qwen-(plus|flash)(?:-(latest|\d{4}-\d{2}-\d{2}))?$/i.exec(model);
  const legacySupported = legacyHybrid !== null && (
    !legacyHybrid[2] || legacyHybrid[2].toLowerCase() === 'latest' ||
    legacyHybrid[2] >= (legacyHybrid[1].toLowerCase() === 'plus' ? '2025-04-28' : '2025-07-28')
  );
  const hybridMaxModels = ['qwen3.8-max', 'qwen3.7-max', 'qwen3.7-max-2026-05-20', 'qwen3.7-max-2026-06-08'];
  return isDashScope && (hybridModel || legacySupported || hybridMaxModels.includes(model.toLowerCase()));
}

const MAX_AI_ATTEMPTS = 2; // 首次请求 + 最多 1 次校验失败重试
const ALLOWED_ACTIONS = new Set<string>([...AI_ANALYSIS_JSON_SCHEMA.properties.action.enum]);
const ALLOWED_CONFIDENCE = new Set<string>([...AI_ANALYSIS_JSON_SCHEMA.properties.confidence.enum]);
const ALLOWED_PLAY_MODES = new Set(['order', 'random', 'single', 'loop', 'singlePlay']);

function isNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0;
}

function isPositiveInteger(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value > 0;
}

function normalizeParams(value: unknown): AIAnalysisResult['params'] {
  if (value === undefined || value === null) return {};
  if (typeof value !== 'object' || Array.isArray(value)) {
    throw new Error('AI response params must be an object');
  }
  return value as AIAnalysisResult['params'];
}

/** 客户端按 JSON Schema 语义做基础校验；不通过时由 callAI 重试一次。 */
function validateAnalysisResult(result: AIAnalysisResult): void {
  if (!ALLOWED_ACTIONS.has(result.action)) {
    throw new Error(`Invalid AI action: ${String(result.action)}`);
  }
  if (!ALLOWED_CONFIDENCE.has(result.confidence)) {
    throw new Error(`Invalid AI confidence: ${String(result.confidence)}`);
  }
  const p = result.params || {};
  const fail = (message: string): never => {
    throw new Error(`Invalid AI params for ${result.action}: ${message}`);
  };
  switch (result.action) {
    case 'play_song':
      if (!isNonEmptyString(p.name) && !isNonEmptyString(p.artist)) fail('name or artist is required');
      if (p.name !== undefined && typeof p.name !== 'string') fail('name must be a string');
      if (p.artist !== undefined && typeof p.artist !== 'string') fail('artist must be a string');
      break;
    case 'play_artist':
      if (!isNonEmptyString(p.artist)) fail('artist is required');
      break;
    case 'play_playlist':
      if (!isNonEmptyString(p.playlist)) fail('playlist is required');
      break;
    case 'play_index':
      if (!isPositiveInteger(p.index)) fail('index must be a positive integer');
      break;
    case 'set_play_mode':
      if (!ALLOWED_PLAY_MODES.has(String(p.mode))) {
        fail('mode must be one of order|random|single|loop|singlePlay');
      }
      break;
    case 'favorite':
      if (p.action !== 'add' && p.action !== 'remove') fail('action must be add or remove');
      break;
    case 'sleep_timer': {
      const hasDuration = p.duration !== undefined;
      const hasSongsCount = p.songs_count !== undefined;
      if (hasDuration === hasSongsCount) fail('exactly one of duration or songs_count is required');
      if (hasDuration && !isPositiveInteger(p.duration)) fail('duration must be a positive integer');
      if (hasSongsCount && !isPositiveInteger(p.songs_count)) fail('songs_count must be a positive integer');
      break;
    }
    default:
      break;
  }
}

/**
 * AI 口令分析器
 * 调用 LLM API 分析用户语音指令，提取操作类型和参数
 */
export class AIAnalyzer {
  constructor(private schedule?: (run: () => Promise<AIAnalysisResult>, current: () => boolean, scope: string) => Promise<AIAnalysisResult>) { }
  /**
   * 调用 AI 分析用户语音指令（静默模式，失败返回 null）
   * @param query 用户语音文本
   * @param config AI 配置
   * @returns 分析结果，超时或失败返回 null
   */
  async analyze(query: string, config: AIConfig, current = () => true, scope = ''): Promise<AIAnalysisResult | null> {
    if (!config.enabled || !config.api_url || !config.api_key) {
      return null;
    }

    try {
      const run = () => this.callAI(query, config);
      return this.schedule ? await this.schedule(run, current, scope) : await run();
    } catch (e) {
      songloft.log.warn(`[AIAnalyzer] AI analysis failed: ${String(e)}`);
      return null;
    }
  }

  /**
   * 调用 AI 分析用户语音指令（严格模式，失败则抛出异常）
   * 用于测试页面等需要显示具体错误原因的场景
   * @param query 用户语音文本
   * @param config AI 配置
   * @returns 分析结果
   */
  async strictAnalyze(query: string, config: AIConfig): Promise<AIAnalysisResult | null> {
    if (!config.enabled || !config.api_url || !config.api_key) {
      return null;
    }
    return await this.callAI(query, config);
  }

  /**
   * 调用 LLM API
   *
   * 传 response_format=json_schema（避免 json_object 下 Qwen3.5 的 grammar/误判问题）。
   * 客户端再按同一 JSON Schema 校验输出，校验/解析失败最多重试 1 次。
   */
  private async callAI(query: string, config: AIConfig): Promise<AIAnalysisResult> {
    // 与模型列表端点共用同一套 /v1 归一化规则，避免两处对 api_url 的假设不一致
    const endpoint = aiChatCompletionsUrl(config.api_url);
    const systemPrompt = (config.system_prompt || '').trim() || DEFAULT_AI_SYSTEM_PROMPT;

    let correction = '';
    let lastError: Error | null = null;
    for (let attempt = 0; attempt < MAX_AI_ATTEMPTS; attempt++) {
      const messages = [
        { role: 'system', content: systemPrompt },
        { role: 'user', content: `用户指令：${query}` },
      ];
      if (correction) {
        messages.push({
          role: 'user',
          content: `上一次输出未通过格式校验（${correction}）。请只返回符合要求的 JSON，不要输出解释、思考过程或 Markdown 代码块。`,
        });
      }

      // 不传 max_tokens，由服务端按 auto 处理；temperature 固定 0 保证 JSON 稳定。
      // response_format 使用 json_schema（明确 schema 比 json_object 在 Qwen3.5/mlx-serve 上更稳）。
      const body: Record<string, unknown> = {
        model: config.model,
        messages,
        temperature: 0,
        response_format: AI_RESPONSE_FORMAT,
      };
      // reasoning_split 仅硅基流动（SiliconFlow）原生支持，用于分离推理链使 content 直接是干净 JSON；
      // 其它 OpenAI 兼容接口对未知字段或忽略或严格 400，故按 api_url 条件附加，避免误伤。
      if (/siliconflow/i.test(config.api_url || '')) {
        body.extra_body = { reasoning_split: true };
      }

      // 直接 fetch 的扩展参数必须放在 JSON 顶层；extra_body 是 Python SDK 的透传选项。
      // 口令提取不需要思考链，Qwen3.7-Flash 等默认思考会耗尽短超时预算（#122）。
      const thinkingDisabled = canDisableDashScopeThinking(endpoint, config.model) || isLocalPrivateEndpoint(endpoint);
      if (thinkingDisabled) body.enable_thinking = false;

      try {
        return await requestAI(endpoint, {
          method: 'POST',
          headers: {
            'Authorization': `Bearer ${config.api_key}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify(body),
        }, config.timeout, { kind: 'analysis', model: config.model, thinkingDisabled, queryChars: query.length }, async (resp, requestId) => {
          if (!resp.ok) {
            throw new Error(`API error: ${resp.status} ${await resp.text()}`);
          }

          const data = await resp.json();
          const message = data.choices?.[0]?.message;
          const content = message?.content as string | undefined;
          const finishReason = data.choices?.[0]?.finish_reason as string | undefined;
          const usage = data.usage;
          songloft.log.info(`[AIAnalyzer] id=${requestId} finish_reason=${finishReason ?? 'unavailable'} content_chars=${content?.length ?? 0} reasoning_chars=${message?.reasoning_content?.length ?? 0} prompt_tokens=${usage?.prompt_tokens ?? 'unavailable'} completion_tokens=${usage?.completion_tokens ?? 'unavailable'} reasoning_tokens=${usage?.completion_tokens_details?.reasoning_tokens ?? 'unavailable'}`);
          if (!content) {
            throw new Error('Empty response from AI API');
          }

          if (finishReason && finishReason !== 'stop') {
            songloft.log.warn(`[AIAnalyzer] id=${requestId} content may be truncated`);
          }

          const result = this.parseResponse(content);
          songloft.log.info(`[AIAnalyzer] id=${requestId} parsed=true confidence=${result.confidence} attempt=${attempt + 1}`);
          return result;
        });
      } catch (e) {
        const raw = e instanceof Error ? e.message : String(e);
        // 网络错误、HTTP 错误、超时不重试；仅 JSON 解析/字段校验失败进入下一次尝试。
        const retryable = /^(?:Invalid AI|AI response params|No JSON found in response|Failed to parse AI response|Empty response from AI API)/.test(raw);
        if (!retryable || attempt >= MAX_AI_ATTEMPTS - 1) {
          throw new Error(raw);
        }
        lastError = new Error(raw);
        correction = raw.slice(0, 180);
        songloft.log.warn(`[AIAnalyzer] attempt=${attempt + 1} invalid response, retrying once: ${correction}`);
      }
    }
    throw lastError || new Error('Failed to parse AI response');
  }

  /**
   * 解析 AI 返回的 JSON
   * reasoning_split=true 时 content 直接是干净 JSON，尝试直接解析
   * 解析失败则兜底：从内容中提取 JSON
   */
  parseResponse(content: string): AIAnalysisResult {
    const trimmed = content.trim();

    // 优先尝试直接解析（reasoning_split=true 时 content 直接是 JSON）
    let directResult: AIAnalysisResult | null = null;
    try {
      const parsed = JSON.parse(trimmed);
      directResult = {
        action: parsed.action,
        params: normalizeParams(parsed.params),
        confidence: parsed.confidence,
        rawText: typeof parsed.rawText === 'string' ? parsed.rawText : '',
      };
      validateAnalysisResult(directResult);
      return directResult;
    } catch (error) {
      if (directResult) {
        throw error instanceof Error ? error : new Error(String(error));
      }
      songloft.log.warn(`[AIAnalyzer] Direct JSON parse failed, content_chars=${content.length}; trying fallback`);
    }

    // 兜底：去掉思考标签后再提取 JSON
    let cleaned = trimmed
      .replace(/<(?:think|thought)>[\s\S]*?<\/(?:think|thought)>/gi, '')
      .replace(/[\[\]<>/?]*(?:think|思考|THINK)[\[\]<>/?]*/gi, '')
      .trim();

    // 去掉外层 markdown 代码块包裹 (如 ```json ... ``` 或 ``` ... ```)
    cleaned = cleaned.replace(/^\`\`\`(?:json)?\s*/i, '').replace(/\s*\`\`\`\s*$/i, '').trim();

    const firstBrace = cleaned.indexOf('{');
    if (firstBrace === -1) {
      throw new Error('No JSON found in response');
    }

    let end = cleaned.lastIndexOf('}');
    let jsonStr = '';
    let parsed = null;

    while (end > firstBrace) {
      try {
        jsonStr = cleaned.slice(firstBrace, end + 1);
        parsed = JSON.parse(jsonStr);
        break;
      } catch {
        end = cleaned.lastIndexOf('}', end - 1);
      }
    }

    if (!parsed || typeof parsed !== 'object') {
      songloft.log.warn(`[AIAnalyzer] Fallback JSON parse also failed, extracted_chars=${jsonStr.length}`);
      throw new Error('Failed to parse AI response');
    }

    const result: AIAnalysisResult = {
      action: parsed.action,
      params: normalizeParams(parsed.params),
      confidence: parsed.confidence,
      rawText: typeof parsed.rawText === 'string' ? parsed.rawText : '',
    };
    validateAnalysisResult(result);
    return result;
  }
}
