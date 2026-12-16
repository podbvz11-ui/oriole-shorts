// SOOP 다시보기 정보·채팅 읽기 (비공식 API — yt-dlp의 SOOP 추출기와 같은 방식).
// 영상 파일은 내려받지 않고, 화질별 HLS 주소를 그대로 쓴다.
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36'

// SOOP 접속: 연결이 잠깐 끊기면(Node의 "fetch failed") 몇 번 다시 시도하고, 그래도 안 되면 한국어로 알려 준다
export async function soopFetch(url, opts = {}, tries = 3) {
  for (let i = 0; ; i++) {
    try {
      return await fetch(url, {...opts, headers: {'User-Agent': UA, ...opts.headers}, signal: opts.signal || AbortSignal.timeout(20000)})
    } catch (e) {
      if (opts.signal?.aborted) throw e
      if (i + 1 >= tries) {
        const why = e.cause?.code || e.cause?.message || e.name || e.message
        throw Error(`SOOP 서버에 연결하지 못했어요(${why}). 인터넷 연결을 확인하고 잠시 뒤 다시 시도해 주세요.`)
      }
      await new Promise(res => setTimeout(res, 800 * (i + 1)))
    }
  }
}

// 다시보기 주소(또는 번호)에서 영상 번호를 꺼낸다
export function parseVodUrl(input) {
  const s = String(input || '').trim()
  if (/^\d{5,}$/.test(s)) return s
  const m = s.match(/^https?:\/\/vod\.(?:sooplive\.(?:com|co\.kr)|afreecatv\.com)\/(?:player|PLAYER\/STATION)\/(\d+)/i)
  return m ? m[1] : null
}

export const QUALITIES = ['1080', '720', '540']

function qualityKey(q) {
  const h = Number(String(q.resolution || '').split('x')[1]) || Number(String(q.label).replace(/\D/g, ''))
  return h >= 1000 ? '1080' : h >= 700 ? '720' : h >= 500 ? '540' : null
}

export async function getVod(id) {
  const r = await soopFetch('https://api.m.sooplive.com/station/video/a/view', {
    method: 'POST',
    headers: {'Content-Type': 'application/x-www-form-urlencoded', Referer: `https://vod.sooplive.com/player/${id}`},
    body: new URLSearchParams({nTitleNo: id, nApiLevel: 10}),
  })
  if (!r.ok) throw Error(`SOOP 응답 오류 (${r.status})`)
  const j = await r.json()
  const d = j.data || {}
  if (d.code === -6221) throw Error('없는 다시보기예요. 주소를 확인해 주세요.')
  if (d.code === -6205) throw Error('비공개 다시보기라 열 수 없어요.')
  let offset = 0
  const files = []
  for (const f of d.files || []) {
    if (!f.file) continue
    const q = {}
    for (const x of f.quality_info || []) { const k = qualityKey(x); if (k && x.file && !q[k]) q[k] = x.file }
    if (!Object.keys(q).length) q['720'] = f.file
    const duration = (f.duration || 0) / 1000
    files.push({index: files.length, offset, duration, quality: q, audio: f.radio_url || null, chat: f.chat || null, start: f.file_start || null})
    offset += duration
  }
  if (!files.length) {
    if (d.sub_upload_type) throw Error('구독자 전용 다시보기라 열 수 없어요.')
    if (d.adult_status === 'notLogin') throw Error('19세 이상 다시보기라 열 수 없어요.')
    throw Error('재생할 수 있는 영상이 없는 다시보기예요.')
  }
  const thumb = String(d.thumb || '').replace(/^\/\//, 'https://')
  return {
    id: String(id), title: d.full_title || d.title || '', streamer: d.writer_nick || '', streamerId: d.bj_id || '',
    duration: offset, thumb, date: d.broad_start || d.write_tm || '', files, fetchedAt: Date.now(),
  }
}

// 전체 시간(여러 파트를 이은 시간) → 파트와 파트 안의 시간
export function locate(vod, t) {
  for (const f of vod.files) if (t < f.offset + f.duration || f === vod.files.at(-1)) return {file: f, local: Math.max(0, t - f.offset)}
  return null
}

const ENT = {amp: '&', lt: '<', gt: '>', quot: '"', apos: "'"}
const unescape = s => s.replace(/&(#x?[0-9a-f]+|\w+);/gi, (m, e) => e[0] === '#' ? String.fromCodePoint(e[1].toLowerCase() === 'x' ? parseInt(e.slice(2), 16) : Number(e.slice(1))) : ENT[e] ?? m)
const field = (block, tag) => {
  const m = block.match(new RegExp(`<${tag}>(?:<!\\[CDATA\\[([\\s\\S]*?)\\]\\]>|([\\s\\S]*?))</${tag}>`))
  return m ? (m[1] ?? unescape(m[2] || '')) : null
}

// 채팅 다시보기 XML(300초 단위) → [{t, m, kind}]. kind: chat | gift(별풍선·스티커 등)
export function parseChatXml(xml, base = 0) {
  const out = []
  for (const m of xml.matchAll(/<(chat|balloon|adballoon|sticker|ogq|subscribe|[a-z]+_gift)>([\s\S]*?)<\/\1>/g)) {
    const t = Number(field(m[2], 't'))
    if (!Number.isFinite(t)) continue
    out.push({t: +(base + t).toFixed(1), m: m[1] === 'chat' ? (field(m[2], 'm') || '') : '', kind: m[1] === 'chat' ? 'chat' : 'gift'})
  }
  return out
}

async function fetchText(url, tries = 3) {
  for (let i = 0; ; i++) {
    try {
      const r = await soopFetch(url, {}, 2)
      if (!r.ok) throw Error('SOOP 채팅 응답 오류 ' + r.status)
      return await r.text()
    } catch (e) { if (i + 1 >= tries) throw e; await new Promise(res => setTimeout(res, 800 * (i + 1))) }
  }
}

// 다시보기 전체 채팅 (파트 오프셋을 더한 전체 시간 기준)
export async function getChat(vod, onProgress) {
  const jobs = []
  for (const f of vod.files) if (f.chat) for (let s = 0; s < f.duration; s += 300) jobs.push({f, s})
  const out = []
  let done = 0, next = 0
  const worker = async () => {
    while (next < jobs.length) {
      const {f, s} = jobs[next++]
      const xml = await fetchText(`${f.chat}&startTime=${s}`)
      // 이 조각의 t는 파트 안의 시간 — 다른 조각과 겹치지 않게 [s, s+300) 범위만 쓴다
      for (const c of parseChatXml(xml, f.offset)) if (c.t - f.offset >= s && c.t - f.offset < s + 300) out.push(c)
      onProgress?.(++done / jobs.length)
    }
  }
  await Promise.all(Array.from({length: Math.min(6, jobs.length)}, worker))
  return out.sort((a, b) => a.t - b.t)
}
