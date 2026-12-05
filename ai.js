// Vercel 서버 함수: /api/ai
// 로그인한 "모임 멤버"만 Gemini를 쓸 수 있게 확인한 뒤, 서버에 숨긴 키로 Gemini를 불러요.
// Vercel 환경변수: ANTHROPIC_API_KEY 가 있으면 Claude를, 없으면 GEMINI_API_KEY 로 Gemini를 써요.
// (선택) CLAUDE_MODEL, GEMINI_MODEL

module.exports = async (req, res) => {
  if (req.method !== 'POST') return res.status(405).json({ error: 'POST만 쓸 수 있어요.' });

  const GEMINI_API_KEY = process.env.GEMINI_API_KEY;
  const ANTHROPIC_API_KEY = process.env.ANTHROPIC_API_KEY;
  const FIREBASE_PROJECT_ID = process.env.FIREBASE_PROJECT_ID || 'jeondokgongyukchae';
  const MODEL = process.env.GEMINI_MODEL || 'gemini-3.8-flash';
  if (!GEMINI_API_KEY && !ANTHROPIC_API_KEY) {
    return res.status(500).json({ error: 'Vercel 환경변수에 ANTHROPIC_API_KEY 또는 GEMINI_API_KEY를 넣고 Redeploy 해 주세요.' });
  }

  // 1) 로그인 토큰 확인 + 멤버인지 확인
  //    사용자의 토큰으로 members/{uid} 문서를 읽어 봐요. Firestore 규칙상 멤버만 읽을 수 있어서,
  //    읽기에 성공하면 "토큰이 진짜이고 모임 멤버"라는 뜻이에요.
  const token = (req.headers.authorization || '').replace(/^Bearer\s+/i, '');
  if (!token) return res.status(401).json({ error: '로그인이 필요해요.' });
  let uid;
  try {
    uid = JSON.parse(Buffer.from(token.split('.')[1], 'base64url').toString()).user_id;
  } catch (e) {
    return res.status(401).json({ error: '로그인 정보가 올바르지 않아요.' });
  }
  const check = await fetch(
    `https://firestore.googleapis.com/v1/projects/${FIREBASE_PROJECT_ID}/databases/(default)/documents/members/${encodeURIComponent(uid)}`,
    { headers: { Authorization: 'Bearer ' + token } }
  );
  if (!check.ok) return res.status(403).json({ error: '모임 멤버만 AI 기능을 쓸 수 있어요. 다시 로그인해 주세요.' });

  // 2) Gemini 호출
  const prompt = String((req.body && req.body.prompt) || '').slice(0, 20000);
  if (!prompt) return res.status(400).json({ error: '보낼 내용이 없어요.' });

  // ── Claude (키가 있으면 우선 사용) ──
  if (ANTHROPIC_API_KEY) {
    try {
      const r = await fetch('https://api.anthropic.com/v1/messages', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-api-key': ANTHROPIC_API_KEY, 'anthropic-version': '2023-06-01' },
        body: JSON.stringify({
          model: process.env.CLAUDE_MODEL || 'claude-haiku-5-5',
          max_tokens: 4096,
          system: '요청한 JSON 객체 하나만 출력해. 설명이나 코드 블록 표시는 붙이지 마.',
          messages: [{ role: 'user', content: prompt }]
        })
      });
      const j = await r.json();
      if (!r.ok) return res.status(502).json({ error: 'Claude 오류: ' + (j.error?.message || r.status) });
      const txt = (j.content || []).filter(c => c.type === 'text').map(c => c.text).join('');
      const m = txt.match(/\{[\s\S]*\}/);
      return res.status(200).json({ result: JSON.parse(m ? m[0] : '{}') });
    } catch (e) {
      return res.status(500).json({ error: 'AI 답을 정리하지 못했어요. 다시 시도해 주세요.' });
    }
  }

  // 칸 나누기처럼 간단한 일은 '생각하는 단계'를 최소로 줄여서 빠르게 답하게 해요.
  // 모델마다 설정 이름이 달라서, 안 맞으면 다음 방식으로 다시 시도해요.
  const thinkingOptions = [
    { thinkingConfig: { thinkingLevel: 'minimal' } },
    { thinkingConfig: { thinkingLevel: 'low' } },
    { thinkingConfig: { thinkingBudget: 0 } },
    {}
  ];
  try {
    let j, r;
    for (const extra of thinkingOptions) {
      r = await fetch(
        `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(MODEL)}:generateContent`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'x-goog-api-key': GEMINI_API_KEY },
          body: JSON.stringify({
            contents: [{ parts: [{ text: prompt }] }],
            generationConfig: { responseMimeType: 'application/json', maxOutputTokens: 4096, ...extra }
          })
        }
      );
      j = await r.json();
      // 설정 이름이 이 모델과 안 맞아서 생긴 오류(400)면 다음 방식으로
      if (r.status === 400 && /think/i.test(j.error?.message || '')) continue;
      break;
    }
    if (!r.ok) return res.status(502).json({ error: 'Gemini 오류: ' + (j.error?.message || r.status) });
    const txt = (j.candidates?.[0]?.content?.parts || []).filter(p => !p.thought).map(p => p.text || '').join('') || '{}';
    const result = JSON.parse(txt.replace(/^```json\s*|```\s*$/g, '').trim());
    return res.status(200).json({ result });
  } catch (e) {
    return res.status(500).json({ error: 'AI 답을 정리하지 못했어요. 다시 시도해 주세요.' });
  }
};
