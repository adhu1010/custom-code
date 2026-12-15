const PRIMARY_MODEL = process.env.GEMINI_MODEL || 'gemini-4-hydrogen';
const FALLBACK_MODEL = process.env.GEMINI_FALLBACK_MODEL || 'gemini-3.8-flash';
const ALLOWED_THINKING_LEVELS = new Set(['low', 'medium', 'high', 'xhigh']);

function resolveThinkingLevel(requested) {
  const candidate = String(requested || process.env.GEMINI_THINKING_LEVEL || 'medium').toLowerCase().trim();
  return ALLOWED_THINKING_LEVELS.has(candidate) ? candidate : 'medium';
}

function buildPayload(body, thinkingLevel) {
  const base = body?.payload && typeof body.payload === 'object'
    ? { ...body.payload }
    : {
        contents: body?.contents || [{ parts: [{ text: String(body?.prompt || '') }] }],
        ...(body?.systemInstruction ? { systemInstruction: body.systemInstruction } : {}),
        ...(body?.generationConfig ? { generationConfig: body.generationConfig } : {})
      };

  const existingGenConfig = base.generationConfig && typeof base.generationConfig === 'object'
    ? base.generationConfig
    : {};
  const existingThinking = existingGenConfig.thinkingConfig && typeof existingGenConfig.thinkingConfig === 'object'
    ? existingGenConfig.thinkingConfig
    : {};

  base.generationConfig = {
    ...existingGenConfig,
    thinkingConfig: {
      thinkingLevel,
      ...existingThinking
    }
  };
  return base;
}

async function callModel(model, apiKey, payload) {
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(apiKey)}`;
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload)
  });
  const data = await res.json().catch(() => ({}));
  return { res, data };
}

function extractResponseText(data) {
  const parts = data?.candidates?.[0]?.content?.parts;
  if (!Array.isArray(parts)) return '';
  const nonThought = parts.find(p => !p?.thought && typeof p?.text === 'string');
  if (nonThought) return nonThought.text;
  const anyText = parts.find(p => typeof p?.text === 'string');
  return anyText ? anyText.text : '';
}

export async function POST(request) {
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

  const primaryModel = typeof body?.model === 'string' && body.model.trim()
    ? body.model.trim()
    : PRIMARY_MODEL;
  const thinkingLevel = resolveThinkingLevel(body?.thinkingLevel);
  const payload = buildPayload(body, thinkingLevel);

  try {
    let usedModel = primaryModel;
    let rateLimitedFallback = false;
    let { res: upstream, data } = await callModel(usedModel, apiKey, payload);

    if (upstream.status === 429 && usedModel !== FALLBACK_MODEL) {
      usedModel = FALLBACK_MODEL;
      rateLimitedFallback = true;
      ({ res: upstream, data } = await callModel(usedModel, apiKey, payload));
    }

    if (!upstream.ok) {
      const errMsg = data?.error?.message || `Gemini API returned HTTP ${upstream.status}`;
      return Response.json(
        {
          fallback: true,
          model: usedModel,
          rateLimitedFallback,
          error: errMsg,
          status: upstream.status
        },
        { status: 200 }
      );
    }

    return Response.json({
      fallback: false,
      model: usedModel,
      thinkingLevel,
      rateLimitedFallback,
      text: extractResponseText(data),
      data
    });
  } catch (err) {
    return Response.json(
      {
        fallback: true,
        error: err && err.message ? err.message : 'Upstream Gemini request failed.'
      },
      { status: 200 }
    );
  }
}

export async function OPTIONS() {
  return new Response(null, { status: 204 });
}
