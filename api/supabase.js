import { isAllowedOrigin } from './gemini.js';

function isPublicClientKey(key) {
  if (!key) return false;
  if (key.startsWith('sb_publishable_')) return true;
  if (key.split('.').length === 3) {
    try {
      const payload = JSON.parse(Buffer.from(key.split('.')[1], 'base64url').toString('utf8'));
      if (payload && payload.role === 'anon') return true;
    } catch { /* ignore malformed JWT */ }
  }
  return false;
}

function getSupabaseConfig() {
  const url = String(process.env.SUPABASE_URL || '').trim().replace(/\/+$/, '');
  const serviceKey = String(
    process.env.SUPABASE_SERVICE_ROLE_KEY ||
    process.env.SUPABASE_SECRET_KEY ||
    ''
  ).trim();
  if (!url || !serviceKey) {
    return {
      url,
      serviceKey,
      configured: false,
      reason: 'SUPABASE_URL or SUPABASE_SERVICE_ROLE_KEY is not configured in Vercel environment variables.'
    };
  }
  if (isPublicClientKey(serviceKey)) {
    return {
      url,
      serviceKey,
      configured: false,
      reason: 'SUPABASE_SERVICE_ROLE_KEY is set to a Publishable/anon key. Use the Secret key (sb_secret_...) or legacy service_role JWT from Supabase Dashboard -> Project Settings -> API Keys.'
    };
  }
  return { url, serviceKey, configured: true, reason: '' };
}

async function supabaseRest(config, path, options = {}) {
  const { method = 'GET', body, prefer } = options;
  const headers = {
    apikey: config.serviceKey,
    ...(config.serviceKey.startsWith('sb_') ? {} : { Authorization: `Bearer ${config.serviceKey}` }),
    'Content-Type': 'application/json',
    ...(prefer ? { Prefer: prefer } : {})
  };
  const res = await fetch(`${config.url}/rest/v1/${path}`, {
    method,
    headers,
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    signal: AbortSignal.timeout(12000)
  });
  const text = await res.text();
  let data = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = text;
  }
  if (!res.ok) {
    const errMsg = (data && (data.message || data.error_description || data.hint)) || `Supabase REST HTTP ${res.status}`;
    const err = new Error(errMsg);
    err.status = res.status;
    throw err;
  }
  return data;
}

function toQuestionRow(q) {
  if (!q || !q.id || !q.title) return null;
  const diff = q.difficulty === 'Easy' || q.difficulty === 'Hard' ? q.difficulty : 'Medium';
  const mode = q.mode === 'stdin' ? 'stdin' : 'function';
  return {
    id: String(q.id),
    title: String(q.title),
    difficulty: diff,
    mode,
    source: String(q.source || 'Imported'),
    daily_date: q.dailyDate ? String(q.dailyDate) : null,
    payload: q
  };
}

async function upsertQuestions(config, list) {
  const rows = (Array.isArray(list) ? list : []).map(toQuestionRow).filter(Boolean);
  if (!rows.length) return 0;
  await supabaseRest(config, 'questions?on_conflict=id', {
    method: 'POST',
    body: rows,
    prefer: 'resolution=merge-duplicates,return=minimal'
  });
  return rows.length;
}

async function saveDraftRow(config, problemId, code) {
  if (!problemId) return;
  await supabaseRest(config, 'solutions?on_conflict=draft_problem_id', {
    method: 'POST',
    body: [{
      problem_id: String(problemId),
      draft_problem_id: String(problemId),
      code: String(code || ''),
      status: 'Draft'
    }],
    prefer: 'resolution=merge-duplicates,return=minimal'
  });
}

async function handleLoad(config) {
  const [questions, solutions] = await Promise.all([
    supabaseRest(config, 'questions?select=id,title,difficulty,mode,source,daily_date,payload,created_at,updated_at&order=created_at.desc&limit=300'),
    supabaseRest(config, 'solutions?select=id,problem_id,draft_problem_id,code,status,runtime_ms,passed_count,total_count,created_at,updated_at&order=updated_at.desc&limit=600')
  ]);
  return Response.json({
    configured: true,
    fallback: false,
    questions: Array.isArray(questions) ? questions : [],
    solutions: Array.isArray(solutions) ? solutions : []
  });
}

export async function GET(request) {
  if (!isAllowedOrigin(request)) {
    return Response.json({ fallback: true, error: 'Forbidden origin' }, { status: 403 });
  }

  const config = getSupabaseConfig();
  if (!config.configured) {
    return Response.json({
      configured: false,
      fallback: true,
      reason: config.reason
    });
  }

  try {
    return await handleLoad(config);
  } catch (err) {
    return Response.json(
      {
        configured: true,
        fallback: true,
        error: err && err.message ? err.message : 'Failed to load data from Supabase.'
      },
      { status: 500 }
    );
  }
}

export async function POST(request) {
  if (!isAllowedOrigin(request)) {
    return Response.json({ fallback: true, error: 'Forbidden origin' }, { status: 403 });
  }

  const config = getSupabaseConfig();
  if (!config.configured) {
    return Response.json({
      configured: false,
      fallback: true,
      reason: config.reason
    });
  }

  let body;
  try {
    body = await request.json();
  } catch {
    return Response.json({ fallback: true, error: 'Invalid JSON request body.' }, { status: 400 });
  }

  const action = String(body?.action || '').trim();
  try {
    if (action === 'load') {
      return await handleLoad(config);
    }

    if (action === 'upsert_questions') {
      const count = await upsertQuestions(config, body.questions);
      return Response.json({ ok: true, count });
    }

    if (action === 'clear_questions') {
      await supabaseRest(config, 'questions?id=neq.__none__', { method: 'DELETE' });
      return Response.json({ ok: true });
    }

    if (action === 'delete_question') {
      const id = String(body?.id || '').trim();
      if (!id) return Response.json({ ok: false, error: 'Missing question id' }, { status: 400 });
      await supabaseRest(config, `questions?id=eq.${encodeURIComponent(id)}`, { method: 'DELETE' });
      return Response.json({ ok: true, id });
    }

    if (action === 'save_draft') {
      const problemId = String(body?.problemId || '').trim();
      if (!problemId) return Response.json({ ok: false, error: 'Missing problemId' }, { status: 400 });
      if (body.question) await upsertQuestions(config, [body.question]);
      await saveDraftRow(config, problemId, body.code);
      return Response.json({ ok: true, problemId });
    }

    if (action === 'save_submission') {
      const problemId = String(body?.problemId || '').trim();
      if (!problemId) return Response.json({ ok: false, error: 'Missing problemId' }, { status: 400 });
      if (body.question) await upsertQuestions(config, [body.question]);
      await supabaseRest(config, 'solutions', {
        method: 'POST',
        body: [{
          problem_id: problemId,
          draft_problem_id: null,
          code: String(body?.code || ''),
          status: String(body?.status || 'Submitted'),
          runtime_ms: typeof body?.runtimeMs === 'number' ? body.runtimeMs : null,
          passed_count: typeof body?.passedCount === 'number' ? body.passedCount : null,
          total_count: typeof body?.totalCount === 'number' ? body.totalCount : null
        }],
        prefer: 'return=minimal'
      });
      await saveDraftRow(config, problemId, body.code);
      return Response.json({ ok: true, problemId });
    }

    if (action === 'sync_all') {
      const count = await upsertQuestions(config, body?.questions);
      const drafts = body?.drafts && typeof body.drafts === 'object' ? body.drafts : {};
      for (const [pid, code] of Object.entries(drafts)) {
        if (typeof code === 'string') {
          await saveDraftRow(config, pid, code);
        }
      }
      return Response.json({ ok: true, count });
    }

    return Response.json({ ok: false, error: `Unsupported action: ${action}` }, { status: 400 });
  } catch (err) {
    return Response.json(
      {
        ok: false,
        fallback: true,
        error: err && err.message ? err.message : 'Supabase write failed.'
      },
      { status: 500 }
    );
  }
}
