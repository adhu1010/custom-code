const DEFAULT_MODEL = process.env.GEMINI_MODEL || 'gemini-2.5-flash';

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

  const model = typeof body?.model === 'string' && body.model.trim()
    ? body.model.trim()
    : DEFAULT_MODEL;

  const payload = body?.payload && typeof body.payload === 'object'
    ? body.payload
    : {
        contents: body?.contents || [{ parts: [{ text: String(body?.prompt || '') }] }],
        ...(body?.systemInstruction ? { systemInstruction: body.systemInstruction } : {}),
        ...(body?.generationConfig ? { generationConfig: body.generationConfig } : {})
      };

  const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(apiKey)}`;

  try {
    const upstream = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    });

    const data = await upstream.json().catch(() => ({}));

    if (!upstream.ok) {
      const errMsg = data?.error?.message || `Gemini API returned HTTP ${upstream.status}`;
      return Response.json(
        { fallback: true, error: errMsg, status: upstream.status },
        { status: 200 }
      );
    }

    const text = data?.candidates?.[0]?.content?.parts?.[0]?.text || '';
    return Response.json({
      fallback: false,
      text,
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
