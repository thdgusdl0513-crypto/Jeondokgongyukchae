// Vercel 서버 함수: /api/ai
// 로그인한 "모임 멤버"만 AI를 쓸 수 있게 확인한 뒤, 서버에 숨긴 키로 AI를 불러요.
// Vercel 환경변수: ANTHROPIC_API_KEY 가 있으면 Claude를, 없으면 GEMINI_API_KEY 로 Gemini를 써요.
// (선택) CLAUDE_MODEL, GEMINI_MODEL, FIREBASE_PROJECT_ID

const FIREBASE_PROJECT_ID = process.env.FIREBASE_PROJECT_ID || 'jeondokgongyukchae';

// AI 답에서 JSON 부분만 꺼내요 (앞뒤 설명, ```json 표시가 붙어도 괜찮게)
function pickJson(txt) {
  const t = String(txt || '').replace(/```(?:json)?/gi, '').trim();
  try { return JSON.parse(t); } catch (_) {}
  const a = t.indexOf('{'), b = t.lastIndexOf('}');
  if (a >= 0 && b > a) { try { return JSON.parse(t.slice(a, b + 1)); } catch (_) {} }
  return null;
}

async function askClaude(prompt, key) {
  const r = await fetch('https://api.anthropic.com/v1/messages', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-api-key': key, 'anthropic-version': '2023-06-01' },
    body: JSON.stringify({
      model: process.env.CLAUDE_MODEL || 'claude-haiku-5-5',
      max_tokens: 8000,
      system: '요청한 JSON 객체 하나만 출력해. 설명이나 코드 블록 표시는 붙이지 마.',
      messages: [{ role: 'user', content: prompt }]
    })
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error('Claude 오류: ' + (j.error?.message || r.status));
  const txt = (j.content || []).filter(c => c.type === 'text').map(c => c.text).join('');
  return { txt, cut: j.stop_reason === 'max_tokens' };
}

async function askGemini(prompt, key) {
  const model = process.env.GEMINI_MODEL || 'gemini-3.8-flash';
  // 간단한 일이라 '생각하는 단계'를 최소로 (모델마다 설정 이름이 달라서 안 맞으면 다음 방식으로)
  const tries = [{ thinkingConfig: { thinkingLevel: 'minimal' } }, { thinkingConfig: { thinkingLevel: 'low' } }, { thinkingConfig: { thinkingBudget: 0 } }, {}];
  let r, j;
  for (const extra of tries) {
    r = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-goog-api-key': key },
      body: JSON.stringify({
        contents: [{ parts: [{ text: prompt }] }],
        generationConfig: { responseMimeType: 'application/json', maxOutputTokens: 8192, ...extra }
      })
    });
    j = await r.json().catch(() => ({}));
    if (r.status === 400 && /think/i.test(j.error?.message || '')) continue;
    break;
  }
  if (!r.ok) throw new Error('Gemini 오류: ' + (j.error?.message || r.status));
  const c = j.candidates?.[0];
  if (!c) throw new Error('Gemini가 답을 주지 않았어요' + (j.promptFeedback?.blockReason ? ` (${j.promptFeedback.blockReason})` : '') + '.');
  const txt = (c.content?.parts || []).filter(p => !p.thought).map(p => p.text || '').join('');
  return { txt, cut: c.finishReason === 'MAX_TOKENS' };
}

module.exports = async (req, res) => {
  if (req.method !== 'POST') return res.status(405).json({ error: 'POST만 쓸 수 있어요.' });

  // 환경변수에 키 말고 다른 글자(예시 명령어 등)가 같이 들어가도 키 부분만 골라 써요
  const CLAUDE_KEY = (String(process.env.ANTHROPIC_API_KEY || '').match(/sk-ant-[A-Za-z0-9_\-]+/) || [])[0];
  const GEMINI_KEY = String(process.env.GEMINI_API_KEY || '').trim().replace(/^["']|["']$/g, '');
  if (!CLAUDE_KEY && !GEMINI_KEY) return res.status(500).json({ error: 'Vercel 환경변수에 ANTHROPIC_API_KEY 또는 GEMINI_API_KEY를 넣고 Redeploy 해 주세요.' });

  // 1) 로그인 토큰 + 모임 멤버인지 확인 (멤버만 읽을 수 있는 members 문서를 사용자 토큰으로 읽어 봐요)
  const token = (req.headers.authorization || '').replace(/^Bearer\s+/i, '');
  if (!token) return res.status(401).json({ error: '로그인이 필요해요.' });
  let uid;
  try { uid = JSON.parse(Buffer.from(token.split('.')[1], 'base64url').toString()).user_id; }
  catch (e) { return res.status(401).json({ error: '로그인 정보가 올바르지 않아요.' }); }
  const check = await fetch(
    `https://firestore.googleapis.com/v1/projects/${FIREBASE_PROJECT_ID}/databases/(default)/documents/members/${encodeURIComponent(uid)}`,
    { headers: { Authorization: 'Bearer ' + token } }
  ).catch(() => null);
  if (!check || !check.ok) return res.status(403).json({ error: '모임 멤버만 AI 기능을 쓸 수 있어요. 다시 로그인해 주세요.' });

  // 2) AI 호출 (JSON이 깨져 오면 한 번 더 시도)
  const body = typeof req.body === 'string' ? (() => { try { return JSON.parse(req.body); } catch (_) { return {}; } })() : (req.body || {});
  const prompt = String(body.prompt || '').slice(0, 20000);
  if (!prompt) return res.status(400).json({ error: '보낼 내용이 없어요.' });

  const ask = p => CLAUDE_KEY ? askClaude(p, CLAUDE_KEY) : askGemini(p, GEMINI_KEY);
  try {
    let out = await ask(prompt), result = pickJson(out.txt);
    if (!result) { out = await ask(prompt + '\n\n반드시 올바른 JSON 객체 하나만, 다른 글자 없이 출력해.'); result = pickJson(out.txt); }
    if (!result) {
      const why = out.cut ? '답이 너무 길어 중간에 끊겼어요. 말한 내용을 나눠서 해 보세요.' : 'AI 답이 JSON 형식이 아니었어요. 다시 시도해 주세요.';
      return res.status(502).json({ error: why, raw: String(out.txt).slice(0, 300) });
    }
    return res.status(200).json({ result });
  } catch (e) {
    // 오류 문구에 키가 섞여 화면에 보이지 않게 가려요
    const msg = String(e.message || 'AI 호출 중 문제가 생겼어요.').replace(/sk-ant-[A-Za-z0-9_\-]+/g, '(키 가림)').replace(/AIza[0-9A-Za-z_\-]+|AQ\.[0-9A-Za-z_\-]+/g, '(키 가림)');
    return res.status(500).json({ error: /invalid header value/i.test(msg) ? 'Vercel 환경변수의 키 값이 올바르지 않아요. 키만 넣었는지 확인해 주세요.' : msg });
  }
};
