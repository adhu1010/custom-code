export const MODEL_CHAINS = {
  // Primary reasoning model first; put steady gemini-3.6-flash ahead of gemini-3.8-flash to avoid stalled retries
  generate: [
    'gemini-4-hydrogen',
    'gemini-3.6-flash',
    'gemini-3.8-flash'
  ],
  coach: [
    'gemini-3.6-flash',
    'gemini-4-hydrogen',
    'gemini-3.8-flash'
  ],
  // Ultra-fast Lite models first for text/README parsing
  parse: [
    'gemini-3.5-flash-lite',
    'gemini-3.1-flash-lite',
    'gemini-3.6-flash'
  ]
};

const DEFAULT_MAX_OUTPUT_TOKENS = {
  generate: 6144,
  coach: 1536,
  parse: 3072
};

const ALLOWED_THINKING_LEVELS = new Set(['low', 'medium']);
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function resolveThinkingLevel(requested) {
  const candidate = String(requested || process.env.GEMINI_THINKING_LEVEL || 'medium').toLowerCase().trim();
  return ALLOWED_THINKING_LEVELS.has(candidate) ? candidate : 'medium';
}

function resolveModelChain(task, explicitModel) {
  const baseChain = MODEL_CHAINS[task] || MODEL_CHAINS.generate;
  const override = explicitModel || process.env.GEMINI_MODEL || '';
  if (!override) return [...baseChain];
  return [override, ...baseChain.filter((m) => m !== override)];
}

function buildPayloadForModel(body, model, thinkingLevel, task = 'generate') {
  const base = body?.payload && typeof body.payload === 'object'
    ? { ...body.payload }
    : {
      contents: body?.contents || [{ parts: [{ text: String(body?.prompt || '') }] }],
      ...(body?.systemInstruction ? { systemInstruction: body.systemInstruction } : {}),
      ...(body?.generationConfig ? { generationConfig: body.generationConfig } : {})
    };

  const existingGenConfig = base.generationConfig && typeof base.generationConfig === 'object'
    ? { ...base.generationConfig }
    : {};

  // Cap maxOutputTokens so hidden thinking tokens + JSON output cannot run away
  const defaultCap = DEFAULT_MAX_OUTPUT_TOKENS[task] || DEFAULT_MAX_OUTPUT_TOKENS.generate;
  if (typeof existingGenConfig.maxOutputTokens !== 'number' || existingGenConfig.maxOutputTokens > defaultCap) {
    existingGenConfig.maxOutputTokens = defaultCap;
  }

  if (!model.includes('flash-lite')) {
    const existingThinking = existingGenConfig.thinkingConfig && typeof existingGenConfig.thinkingConfig === 'object'
      ? existingGenConfig.thinkingConfig
      : {};
    existingGenConfig.thinkingConfig = {
      thinkingLevel,
      ...existingThinking
    };
  }

  if (Object.keys(existingGenConfig).length > 0) {
    base.generationConfig = existingGenConfig;
  }
  return base;
}

function extractResponseText(data) {
  const parts = data?.candidates?.[0]?.content?.parts;
  if (!Array.isArray(parts)) return '';
  const nonThought = parts.find((p) => !p?.thought && typeof p?.text === 'string');
  if (nonThought) return nonThought.text;
  const anyText = parts.find((p) => typeof p?.text === 'string');
  return anyText ? anyText.text : '';
}

function getModelTimeoutMs(attemptIndex) {
  // Allow 28s for primary model, 16s for secondary (gemini-3.6-flash), 12s for last resort
  if (attemptIndex === 0) return 28000;
  if (attemptIndex === 1) return 16000;
  return 12000;
}

export async function callGeminiWithFallback({
  apiKey,
  task = 'generate',
  body,
  prompt,
  responseSchema,
  thinkingLevel,
  model: explicitModel
}) {
  const models = resolveModelChain(task, explicitModel);
  const resolvedThinking = resolveThinkingLevel(thinkingLevel);
  const requestBody = body || {
    contents: [{ parts: [{ text: String(prompt || '') }] }],
    generationConfig: {
      responseMimeType: 'application/json',
      ...(responseSchema ? { responseSchema } : {})
    }
  };

  let lastError = null;
  let lastStatus = 503;
  const attemptedModels = [];

  for (let i = 0; i < models.length; i++) {
    const model = models[i];
    attemptedModels.push(model);
    const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(apiKey)}`;
    const modelThinking = i > 0 && (resolvedThinking === 'high' || resolvedThinking === 'medium') ? 'low' : resolvedThinking;
    const payload = buildPayloadForModel(requestBody, model, modelThinking, task);

    try {
      const res = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(getModelTimeoutMs(i))
      });

      const data = await res.json().catch(() => ({}));

      if (res.status === 503 || res.status === 429) {
        lastStatus = res.status;
        lastError = new Error(data?.error?.message || `${model} unavailable (${res.status})`);
        if (i < models.length - 1) {
          const jitter = Math.floor(Math.random() * 400);
          await sleep(600 * (i + 1) + jitter);
        }
        continue;
      }

      if (!res.ok) {
        const errMsg = data?.error?.message || `Gemini API returned HTTP ${res.status}`;
        const err = new Error(errMsg);
        err.status = res.status;
        throw err;
      }

      return {
        modelUsed: model,
        thinkingLevel: model.includes('flash-lite') ? 'none' : modelThinking,
        rateLimitedFallback: i > 0,
        attemptedModels,
        text: extractResponseText(data),
        data
      };
    } catch (err) {
      lastError = err;
      const isTimeout = err?.name === 'TimeoutError' || err?.name === 'AbortError';
      if (isTimeout) {
        // Never cascade after a timeout so one stalled call cannot double/triple-bill thinking tokens
        err.status = 504;
        err.attemptedModels = attemptedModels;
        throw err;
      }
      if (err && typeof err.status === 'number' && err.status !== 503 && err.status !== 429) {
        throw err;
      }
      if (i < models.length - 1) {
        const jitter = Math.floor(Math.random() * 400);
        await sleep(600 * (i + 1) + jitter);
      }
    }
  }

  const finalErr = lastError || new Error('All fallback models are temporarily overloaded.');
  finalErr.status = lastStatus;
  finalErr.attemptedModels = attemptedModels;
  throw finalErr;
}

const DEFAULT_ALLOWED_HOSTS = new Set([
  'codeapp.adhwaith.me',
  'localhost',
  '127.0.0.1'
]);

export function isAllowedOrigin(request) {
  const rawOrigin = request.headers.get('origin') || request.headers.get('referer') || '';
  if (!rawOrigin) return false;
  let hostname = '';
  try {
    hostname = new URL(rawOrigin).hostname.toLowerCase();
  } catch {
    return false;
  }
  if (DEFAULT_ALLOWED_HOSTS.has(hostname)) return true;
  if (/^custom-code(?:-[a-z0-9-]+)?\.vercel\.app$/.test(hostname)) return true;

  const extra = String(process.env.ALLOWED_ORIGINS || '')
    .split(',')
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);
  for (const item of extra) {
    try {
      const allowedHost = item.includes('://') ? new URL(item).hostname.toLowerCase() : item;
      if (allowedHost === hostname) return true;
    } catch {
      if (item === hostname) return true;
    }
  }
  return false;
}

export async function POST(request) {
  if (!isAllowedOrigin(request)) {
    return Response.json(
      { fallback: true, error: 'Forbidden origin' },
      { status: 403 }
    );
  }

  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) {
    return Response.json(
      {
        fallback: true,
        reason: 'GEMINI_API_KEY is not configured in the environment.'
      },
      { status: 200 }
    );
  }

  let body;
  try {
    body = await request.json();
  } catch {
    return Response.json(
      { fallback: true, error: 'Invalid JSON request body.' },
      { status: 400 }
    );
  }

  const task = typeof body?.task === 'string' && MODEL_CHAINS[body.task]
    ? body.task
    : 'generate';
  const explicitModel = typeof body?.model === 'string' && body.model.trim()
    ? body.model.trim()
    : '';

  try {
    const result = await callGeminiWithFallback({
      apiKey,
      task,
      body,
      thinkingLevel: body?.thinkingLevel,
      model: explicitModel
    });

    return Response.json({
      fallback: false,
      model: result.modelUsed,
      modelUsed: result.modelUsed,
      task,
      thinkingLevel: result.thinkingLevel,
      rateLimitedFallback: result.rateLimitedFallback,
      attemptedModels: result.attemptedModels,
      text: result.text,
      data: result.data
    });
  } catch (err) {
    return Response.json(
      {
        fallback: true,
        task,
        status: err?.status || 503,
        attemptedModels: err?.attemptedModels || [],
        error: err && err.message ? err.message : 'All fallback models are temporarily overloaded.'
      },
      { status: 200 }
    );
  }
}

export async function OPTIONS() {
  return new Response(null, { status: 204 });
}
