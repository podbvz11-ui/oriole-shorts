// 꾀꼬리 쇼츠 엔진 — 사용자 PC에서 돌아가는 작은 서버(127.0.0.1 전용).
// 웹페이지(공개 사이트 또는 이 엔진이 직접 여는 페이지)가 이 엔진에 요청하면
// 다시보기 분석·자막·렌더링을 이 PC에서, 사용자 본인의 ChatGPT 계정으로 처리한다.
import http from 'node:http'
import fs from 'node:fs'
import path from 'node:path'
import {spawn} from 'node:child_process'
import {fileURLToPath} from 'node:url'
import {Readable} from 'node:stream'
import {Projects, bgmList, assetList, addAsset, removeAsset, assetPath, BGM_DIR} from './projects.mjs'
import zlib from 'node:zlib'
import {AI} from './ai.mjs'
import {soopFetch} from './vod.mjs'

export const VERSION = '0.1.0'
const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..')
const WEB = path.join(ROOT, 'web')
const CONFIG_FILE = path.join(ROOT, 'config.json')
const config = {port: 7870, allowedOrigins: [], openBrowser: true, ...(fs.existsSync(CONFIG_FILE) ? JSON.parse(fs.readFileSync(CONFIG_FILE, 'utf8')) : {})}
const PORT = Number(process.env.SHORTS_PORT || config.port)
const LOCAL_HOSTS = new Set([`127.0.0.1:${PORT}`, `localhost:${PORT}`])
// 공개 사이트(GitHub Pages)에서도 이 PC의 엔진을 쓸 수 있게 허용한다. 엔진은 127.0.0.1에서만 열려 다른 PC에서는 접속할 수 없다
export const PUBLIC_SITE = 'https://podbvz11-ui.github.io'
const ORIGINS = new Set([`http://127.0.0.1:${PORT}`, `http://localhost:${PORT}`, PUBLIC_SITE, ...config.allowedOrigins])
const PROXY_HOSTS = /(^|\.)(sooplive\.com|sooplive\.co\.kr|afreecatv\.com)$/i
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36'

let usage = null
const ai = new AI({onUsage: u => { usage = u }})
const projects = new Projects(path.join(ROOT, 'data'), ai)
let login = null // 진행 중인 ChatGPT 로그인

const TYPES = {'.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.mp4': 'video/mp4', '.json': 'application/json', '.ico': 'image/x-icon', '.mp3': 'audio/mpeg', '.wav': 'audio/wav', '.ogg': 'audio/ogg', '.m4a': 'audio/mp4', '.flac': 'audio/flac', '.zip': 'application/zip'}

function openUrl(url) {
  if (process.platform === 'win32') spawn('cmd', ['/c', 'start', '""', url.replace(/&/g, '^&')], {windowsHide: true, detached: true, stdio: 'ignore'}).unref()
  else spawn(process.platform === 'darwin' ? 'open' : 'xdg-open', [url], {detached: true, stdio: 'ignore'}).unref()
}

function send(res, status, body, headers = {}) {
  const json = typeof body !== 'string' && !Buffer.isBuffer(body)
  res.writeHead(status, {'Content-Type': json ? 'application/json; charset=utf-8' : 'text/plain; charset=utf-8', 'Cache-Control': 'no-store', ...headers})
  res.end(json ? JSON.stringify(body) : body)
}

async function readJson(req) {
  let raw = ''
  for await (const chunk of req) { raw += chunk; if (raw.length > 2e6) throw Object.assign(Error('요청이 너무 커요.'), {status: 413}) }
  if (!raw) return {}
  try { return JSON.parse(raw) } catch { throw Object.assign(Error('잘못된 요청이에요.'), {status: 400}) }
}

async function readRaw(req, max = 20 * 1024 * 1024) {
  const chunks = []
  let n = 0
  for await (const chunk of req) { n += chunk.length; if (n > max) throw Object.assign(Error('파일이 너무 커요(20MB 이하).'), {status: 413}); chunks.push(chunk) }
  return Buffer.concat(chunks)
}

// 완성된 쇼츠 여러 개를 zip 하나로 (압축 없이 담기만 한다 — mp4는 이미 압축돼 있다)
async function sendZip(res, files, zipName) {
  res.writeHead(200, {'Content-Type': 'application/zip', 'Cache-Control': 'no-store',
    'Content-Disposition': `attachment; filename="shorts.zip"; filename*=UTF-8''${encodeURIComponent(zipName)}`})
  const write = b => new Promise(r => (res.write(b) ? r() : res.once('drain', r)))
  const dos = d => ({time: (d.getHours() << 11) | (d.getMinutes() << 5) | (d.getSeconds() >> 1), date: ((d.getFullYear() - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate()})
  const central = []
  let offset = 0
  for (const f of files) {
    const data = fs.readFileSync(f.file)
    const crc = zlib.crc32(data) >>> 0
    const name = Buffer.from(f.name, 'utf8')
    const {time, date} = dos(fs.statSync(f.file).mtime)
    const h = Buffer.alloc(30)
    h.writeUInt32LE(0x04034b50, 0); h.writeUInt16LE(20, 4); h.writeUInt16LE(0x0800, 6); h.writeUInt16LE(0, 8)
    h.writeUInt16LE(time, 10); h.writeUInt16LE(date, 12); h.writeUInt32LE(crc, 14); h.writeUInt32LE(data.length, 18); h.writeUInt32LE(data.length, 22)
    h.writeUInt16LE(name.length, 26); h.writeUInt16LE(0, 28)
    await write(h); await write(name); await write(data)
    central.push({name, crc, size: data.length, offset, time, date})
    offset += 30 + name.length + data.length
  }
  let cdSize = 0
  for (const e of central) {
    const c = Buffer.alloc(46)
    c.writeUInt32LE(0x02014b50, 0); c.writeUInt16LE(20, 4); c.writeUInt16LE(20, 6); c.writeUInt16LE(0x0800, 8); c.writeUInt16LE(0, 10)
    c.writeUInt16LE(e.time, 12); c.writeUInt16LE(e.date, 14); c.writeUInt32LE(e.crc, 16); c.writeUInt32LE(e.size, 20); c.writeUInt32LE(e.size, 24)
    c.writeUInt16LE(e.name.length, 28); c.writeUInt16LE(0, 30); c.writeUInt16LE(0, 32); c.writeUInt16LE(0, 34); c.writeUInt16LE(0, 36)
    c.writeUInt32LE(0, 38); c.writeUInt32LE(e.offset, 42)
    await write(c); await write(e.name)
    cdSize += 46 + e.name.length
  }
  const end = Buffer.alloc(22)
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(central.length, 8); end.writeUInt16LE(central.length, 10)
  end.writeUInt32LE(cdSize, 12); end.writeUInt32LE(offset, 16)
  await write(end)
  res.end()
}

// 파일 보내기 (영상 탐색용 Range 지원)
function sendFile(req, res, file, extra = {}) {
  if (!fs.existsSync(file)) return send(res, 404, '없음')
  const size = fs.statSync(file).size
  const type = TYPES[path.extname(file).toLowerCase()] || 'application/octet-stream'
  const m = /bytes=(\d*)-(\d*)/.exec(req.headers.range || '')
  if (m) {
    const start = m[1] ? Number(m[1]) : size - Number(m[2])
    const end = m[1] && m[2] ? Math.min(Number(m[2]), size - 1) : size - 1
    if (start >= size || start > end) { res.writeHead(416, {'Content-Range': `bytes */${size}`}); return res.end() }
    res.writeHead(206, {'Content-Type': type, 'Content-Length': end - start + 1, 'Content-Range': `bytes ${start}-${end}/${size}`, 'Accept-Ranges': 'bytes', ...extra})
    fs.createReadStream(file, {start, end}).pipe(res)
  } else {
    res.writeHead(200, {'Content-Type': type, 'Content-Length': size, 'Accept-Ranges': 'bytes', ...extra})
    if (req.method === 'HEAD') return res.end()
    fs.createReadStream(file).pipe(res)
  }
}

// SOOP HLS 재생목록: 주소를 이 엔진의 중계 주소로 바꿔 준다(브라우저가 SOOP CDN에 직접 접근할 수 없어서)
async function hlsPlaylist(res, url) {
  const r = await soopFetch(url)
  if (!r.ok) return send(res, 502, 'SOOP 영상 응답 오류 ' + r.status)
  const text = await r.text()
  const proxied = u => '/api/proxy?u=' + encodeURIComponent(new URL(u, url).href)
  const out = text.split(/\r?\n/).map(line => {
    if (!line) return line
    if (line.startsWith('#')) return line.replace(/URI="([^"]+)"/g, (_, u) => `URI="${proxied(u)}"`)
    return proxied(line)
  }).join('\n')
  send(res, 200, out, {'Content-Type': 'application/vnd.apple.mpegurl'})
}

async function proxy(req, res, target) {
  let u
  try { u = new URL(target) } catch { return send(res, 400, '잘못된 주소') }
  if (u.protocol !== 'https:' || !PROXY_HOSTS.test(u.hostname)) return send(res, 403, '허용되지 않은 주소')
  if (/\.m3u8$/i.test(u.pathname)) return hlsPlaylist(res, u.href)
  const headers = {'User-Agent': UA}
  if (req.headers.range) headers.Range = req.headers.range
  const r = await soopFetch(u, {headers, signal: AbortSignal.timeout(180000)}, 2)
  const h = {'Cache-Control': 'max-age=3600'}
  for (const k of ['content-type', 'content-length', 'content-range', 'accept-ranges']) { const v = r.headers.get(k); if (v) h[k] = v }
  res.writeHead(r.status, h)
  if (!r.body) return res.end()
  Readable.fromWeb(r.body).on('error', () => res.destroy()).pipe(res)
}

const publicProject = p => ({...p, signals: undefined})

async function api(req, res, url) {
  const parts = url.pathname.split('/').filter(Boolean).slice(1) // 'api' 제외
  const M = req.method
  const [a, id, b, cid, c2] = parts

  if (a === 'status' && M === 'GET') {
    if (url.searchParams.get('account') === '1' || !usage) {
      const s = await ai.status()
      if (s.usage) usage = s.usage
      return send(res, 200, {engine: 'oriole-shorts', version: VERSION, account: s, usage, login: !!login})
    }
    return send(res, 200, {engine: 'oriole-shorts', version: VERSION, usage, login: !!login})
  }
  if (a === 'login' && M === 'POST') {
    if (!login) login = ai.login(openUrl).catch(e => ({error: e.message})).finally(() => { setTimeout(() => { login = null }, 0) })
    return send(res, 200, {started: true})
  }
  if (a === 'login' && M === 'DELETE') { try { await (await ai.raw()).cancelLogin() } catch {} login = null; return send(res, 200, {ok: true}) }
  if (a === 'logout' && M === 'POST') { await ai.logout(); usage = null; return send(res, 200, {ok: true}) }
  if (a === 'proxy' && M === 'GET') return proxy(req, res, url.searchParams.get('u'))

  // 배경 음악 목록 (shorts/bgm 폴더)
  if (a === 'bgm' && M === 'GET') {
    if (id) return sendFile(req, res, path.join(BGM_DIR, path.basename(decodeURIComponent(id))))
    return send(res, 200, {files: bgmList(), folder: BGM_DIR})
  }
  // 로고·사진 (올리면 배경을 자동으로 지운다)
  if (a === 'assets') {
    if (!id && M === 'GET') return send(res, 200, assetList())
    if (!id && M === 'POST') return send(res, 200, await addAsset(await readRaw(req), req.headers['content-type'], url.searchParams.get('label') || ''))
    if (id && M === 'GET') return sendFile(req, res, assetPath(id), {'Cache-Control': 'max-age=3600'})
    if (id && M === 'DELETE') { removeAsset(id); return send(res, 200, {ok: true}) }
  }

  if (a === 'projects') {
    if (!id && M === 'GET') return send(res, 200, projects.list())
    if (!id && M === 'POST') { const body = await readJson(req); return send(res, 200, publicProject(await projects.create(body.url))) }
    const p = projects.get(id)
    if (!b && M === 'GET') return send(res, 200, publicProject(p))
    if (!b && M === 'DELETE') { projects.remove(id); return send(res, 200, {ok: true}) }
    if (b === 'signals' && M === 'GET') return send(res, 200, projects.signals(id) || {})
    if (b === 'analyze' && M === 'POST') { const body = await readJson(req); return send(res, 200, publicProject(projects.analyze(id, body))) }
    if (b === 'cancel' && M === 'POST') { projects.cancel(id); return send(res, 200, {ok: true}) }
    if (b === 'hls' && M === 'GET') {
      // /api/projects/:id/hls/:part/:quality.m3u8
      await projects.fresh(p)
      const f = p.vod.files[Number(cid)]
      const q = String(c2 || '').replace(/\.m3u8$/, '')
      const src = f?.quality[q] || f?.quality['720'] || (f && Object.values(f.quality)[0])
      if (!src) return send(res, 404, '없는 영상')
      return hlsPlaylist(res, src)
    }
    if (b === 'zip' && M === 'GET') {
      const files = projects.doneFiles(id)
      if (!files.length) return send(res, 404, {error: '아직 완성된 쇼츠가 없어요.'})
      const zipName = ((p.vod.streamer || '') + ' ' + (p.vod.title || 'shorts')).replace(/[\\/:*?"<>|]/g, '').trim().slice(0, 60) + ' 쇼츠.zip'
      return sendZip(res, files, zipName)
    }
    if (b === 'chat' && M === 'GET') {
      const from = Number(url.searchParams.get('from')) || 0, to = Number(url.searchParams.get('to')) || from + 30
      return send(res, 200, {chats: projects.chats(id, from, Math.min(to, from + 120), 120).map(c => ({t: c.t, m: c.m}))})
    }
    if (b === 'band-all' && M === 'POST') { const body = await readJson(req); return send(res, 200, projects.applyBandAll(id, body.band)) }
    if (b === 'frame' && M === 'GET') return sendFile(req, res, await projects.frame(id, url.searchParams.get('t')), {'Cache-Control': 'max-age=86400'})
    if (b === 'file' && M === 'GET') {
      const name = path.basename(String(cid || ''))
      const file = path.join(projects.folder(id), 'out', name)
      const clip = p.clips.find(x => x.render?.file === name) || (p.combos || []).find(x => x.render?.file === name)
      const dl = url.searchParams.get('download') === '1'
      const fname = ((clip?.title || 'shorts').replace(/[\\/:*?"<>|]/g, '').trim() || 'shorts') + '.mp4'
      return sendFile(req, res, file, dl ? {'Content-Disposition': `attachment; filename="shorts.mp4"; filename*=UTF-8''${encodeURIComponent(fname)}`} : {})
    }
    if (b === 'combos') {
      if (!cid && M === 'POST') return send(res, 200, projects.addCombo(id, await readJson(req)))
      if (cid && !c2 && M === 'PATCH') return send(res, 200, projects.updateCombo(id, cid, await readJson(req)))
      if (cid && !c2 && M === 'DELETE') { projects.removeCombo(id, cid); return send(res, 200, {ok: true}) }
      if (cid && c2 === 'render' && M === 'POST') return send(res, 200, projects.renderCombo(id, cid))
    }
    if (b === 'clips') {
      if (!cid && M === 'POST') { const body = await readJson(req); return send(res, 200, await projects.addClip(id, body)) }
      if (cid && !c2 && M === 'PATCH') return send(res, 200, projects.updateClip(id, cid, await readJson(req)))
      if (cid && !c2 && M === 'DELETE') { projects.deleteClip(id, cid); return send(res, 200, {ok: true}) }
      if (cid && c2 === 'subtitles' && M === 'POST') return send(res, 200, await projects.subtitles(id, cid))
      if (cid && c2 === 'plan' && M === 'POST') return send(res, 200, await projects.plan(id, cid))
      if (cid && c2 === 'dynamic' && M === 'POST') return send(res, 200, await projects.dynamic(id, cid))
      if (cid && c2 === 'suggest' && M === 'POST') return send(res, 200, await projects.suggest(id, cid, await readJson(req)))
      if (cid && c2 === 'render' && M === 'POST') return send(res, 200, projects.render(id, cid))
    }
  }
  send(res, 404, {error: '없는 요청이에요.'})
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://${req.headers.host}`)
  // DNS 리바인딩 방지: 127.0.0.1/localhost 로 들어온 요청만
  if (!LOCAL_HOSTS.has(String(req.headers.host))) return send(res, 403, '허용되지 않은 호스트')
  const origin = req.headers.origin
  if (origin) {
    if (!ORIGINS.has(origin)) return send(res, 403, {error: '이 사이트에서는 엔진을 쓸 수 없어요: ' + origin})
    res.setHeader('Access-Control-Allow-Origin', origin)
    res.setHeader('Vary', 'Origin')
    res.setHeader('Access-Control-Allow-Private-Network', 'true')
  }
  if (req.method === 'OPTIONS') {
    res.writeHead(204, {'Access-Control-Allow-Methods': 'GET, POST, PATCH, DELETE', 'Access-Control-Allow-Headers': 'Content-Type, Range', 'Access-Control-Max-Age': '600'})
    return res.end()
  }
  try {
    if (url.pathname.startsWith('/api/')) return await api(req, res, url)
    // 웹페이지 (엔진이 직접 여는 화면)
    const rel = url.pathname === '/' ? 'index.html' : decodeURIComponent(url.pathname.slice(1))
    const file = path.join(WEB, rel)
    if (!file.startsWith(WEB + path.sep) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) return send(res, 404, '없음')
    sendFile(req, res, file, {'Cache-Control': 'no-cache'})
  } catch (e) {
    if (!e.status) console.error(`[오류] ${req.method} ${url.pathname}: ${e.message || e}`)
    if (!res.headersSent) send(res, e.status || 500, {error: e.message || String(e)})
    else res.destroy()
  }
})

server.on('error', e => {
  if (e.code === 'EADDRINUSE') console.log(`이미 엔진이 실행 중이거나 ${PORT} 포트를 다른 프로그램이 쓰고 있어요.`)
  else console.log('엔진 오류:', e.message)
  process.exit(1)
})

// 작업 하나에서 예상 못 한 오류가 나도 엔진 전체가 꺼지지 않게: 기록만 남기고 계속 돈다
process.on('uncaughtException', e => console.error('[오류] 예상 못 한 문제:', e?.stack || e))
process.on('unhandledRejection', e => console.error('[오류] 예상 못 한 문제:', e?.stack || e))

server.listen(PORT, '127.0.0.1', () => {
  const addr = `http://127.0.0.1:${PORT}`
  console.log(`꾀꼬리 쇼츠 엔진 ${VERSION} 실행 중: ${addr}`)
  if (config.openBrowser && !process.env.SHORTS_NO_BROWSER) openUrl(addr)
})

for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, () => { ai.close(); process.exit(0) })
