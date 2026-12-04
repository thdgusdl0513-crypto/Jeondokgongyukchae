// Vercel 서버 함수: /api/book?query=검색어
// 다음(카카오) 책 검색 API를 서버에서 불러요. 키는 Vercel 환경변수 KAKAO_REST_API_KEY 에만 있어요.

module.exports = async (req, res) => {
  // Vercel 환경변수가 있으면 그걸 쓰고, 없으면 아래 키를 써요
  const key = process.env.KAKAO_REST_API_KEY || '408241440d3fac35190402c9ef44302c';
  if (!key) return res.status(500).json({ error: 'Vercel 환경변수 KAKAO_REST_API_KEY를 설정해 주세요.' });

  const query = String(req.query.query || '').trim().slice(0, 100);
  if (!query) return res.status(400).json({ error: '검색어를 입력해 주세요.' });

  try {
    const r = await fetch(
      'https://dapi.kakao.com/v3/search/book?size=10&query=' + encodeURIComponent(query),
      { headers: { Authorization: 'KakaoAK ' + key } }
    );
    const j = await r.json();
    if (!r.ok) return res.status(502).json({ error: '책 검색 오류: ' + (j.message || r.status) });
    // 화면에 필요한 값만 보내요
    const documents = (j.documents || []).map(d => ({
      title: d.title,
      authors: d.authors,
      publisher: d.publisher,
      thumbnail: d.thumbnail,
      isbn: d.isbn,
      datetime: d.datetime
    }));
    res.setHeader('Cache-Control', 's-maxage=86400');
    return res.status(200).json({ documents });
  } catch (e) {
    return res.status(500).json({ error: '책을 찾지 못했어요. 잠시 후 다시 시도해 주세요.' });
  }
};
