// Vercel 서버 함수: /api/ai
// 로그인한 "모임 멤버"만 Gemini를 쓸 수 있게 확인한 뒤, 서버에 숨긴 키로 Gemini를 불러요.
// Vercel 환경변수: GEMINI_API_KEY (필수), GEMINI_MODEL (선택)

module.exports = async (req, res) => {
  if (req.method !== 'POST') return res.status(405).json({ error: 'POST만 쓸 수 있어요.' });

  const GEMINI_API_KEY = process.env.GEMINI_API_KEY;
  const FIREBASE_PROJECT_ID = process.env.FIREBASE_PROJECT_ID || 'jeondokgongyukchae';
  const MODEL = process.env.GEMINI_MODEL || 'gemini-3.8-flash';
  if (!GEMINI_API_KEY) {
    return res.status(500).json({ error: 'Vercel 환경변수 GEMINI_API_KEY를 설정하고 Redeploy 해 주세요.' });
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

  try {
    const r = await fetch(
      `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(MODEL)}:generateContent`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-goog-api-key': GEMINI_API_KEY },
        body: JSON.stringify({
          contents: [{ parts: [{ text: prompt }] }],
          generationConfig: { responseMimeType: 'application/json' }
        })
      }
    );
    const j = await r.json();
    if (!r.ok) return res.status(502).json({ error: 'Gemini 오류: ' + (j.error?.message || r.status) });
    const txt = (j.candidates?.[0]?.content?.parts || []).map(p => p.text || '').join('') || '{}';
    const result = JSON.parse(txt.replace(/^```json\s*|```\s*$/g, '').trim());
    return res.status(200).json({ result });
  } catch (e) {
    return res.status(500).json({ error: 'AI 답을 정리하지 못했어요. 다시 시도해 주세요.' });
  }
};
