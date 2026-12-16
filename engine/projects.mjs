// 프로젝트(다시보기 하나) 저장과 작업 흐름: 분석(채팅·소리 → 후보 → Astra 검토), 자막, 렌더링.
import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import {getVod, getChat, locate, parseVodUrl} from './vod.mjs'
import {signals, pickCandidates, chatSample} from './highlights.mjs'
import {runMedia} from './media.mjs'
import {buildAss, sfxEvents, bandArea} from './subs.mjs'
import {buildTimeline, EDIT_OPTS, effectEvents, hexColor} from './edit.mjs'
import {SUGGEST_KINDS} from './ai.mjs'
import {fileURLToPath} from 'node:url'

const REFRESH_MS = 20 * 60000 // 영상 주소를 이보다 오래되면 새로 받는다
const newId = () => crypto.randomBytes(4).toString('hex')
const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..')
// 글꼴: shorts/fonts 폴더가 있으면 그곳(직접 넣은 글꼴), 아니면 Windows 글꼴 폴더
const fontsdir = fs.existsSync(path.join(ROOT, 'fonts')) ? path.join(ROOT, 'fonts') : process.platform === 'win32' ? path.join(process.env.WINDIR || 'C:\\Windows', 'Fonts') : null
// 효과음: shorts/sfx/pop.wav 처럼 넣으면 합성음 대신 쓴다
const sfxdir = path.join(ROOT, 'sfx')
// 실제로 쓰이는 화면 구성 (캠 영역이 없으면 split 대신 crop)
const effLayout = c => (c.layout === 'split' && !c.cam ? 'crop' : c.layout)
// 자막 글꼴 이름: config.json의 "font" (예: "Pretendard"). 없으면 맑은 고딕
function fontName() {
  try { return JSON.parse(fs.readFileSync(path.join(ROOT, 'config.json'), 'utf8')).font || null } catch { return null }
}

export const CLIP_DEFAULTS = {layout: 'crop', crop_x: 0.5, cam: null, game: {x: 0, y: 0, w: 1, h: 1}, split_ratio: 0.4, fit_y: 0.5, subtitles: true, show_title: true, sub_style: 'basic',
  sub_color: null, sub_outline: null, sub_sounds: 'literal', segments: [], segRange: null, edit: {on: true, opts: {...EDIT_OPTS}}}
const EDITABLE = ['start', 'end', 'title', 'description', 'hashtags', 'layout', 'crop_x', 'cam', 'game', 'split_ratio', 'fit_y', 'subtitles', 'show_title', 'sub_style',
  'sub_color', 'sub_outline', 'sub_sounds', 'sub_pos', 'sub_dynamic', 'segments', 'edit', 'band', 'boxes']

// 배경 음악: shorts/bgm 폴더에 넣은 음악 파일 (저작권 걱정 없는 음악만 넣도록 안내)
export const BGM_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'bgm')
const BGM_EXT = /\.(mp3|wav|ogg|m4a|flac)$/i
export function bgmList() {
  try { return fs.readdirSync(BGM_DIR).filter(f => BGM_EXT.test(f)).sort() } catch { return [] }
}

// 로고·사진: shorts/assets 폴더 (모든 프로젝트에서 같이 쓴다). <id>.png = 누끼 딴 것, <id>_full.png = 원본
export const ASSET_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'assets')
export const assetPath = name => path.join(ASSET_DIR, path.basename(String(name || '')))
export function assetList() {
  try {
    return fs.readdirSync(ASSET_DIR).filter(f => /^[a-f0-9]{8}\.png$/.test(f)).map(f => {
      let meta = {}
      try { meta = JSON.parse(fs.readFileSync(path.join(ASSET_DIR, f.replace('.png', '.json')), 'utf8')) } catch {}
      return {name: f, full: f.replace('.png', '_full.png'), ...meta}
    }).sort((a, b) => (b.at || 0) - (a.at || 0))
  } catch { return [] }
}
const IMG_EXT = {'image/png': '.png', 'image/jpeg': '.jpg', 'image/webp': '.webp', 'image/gif': '.gif', 'image/bmp': '.bmp'}
export async function addAsset(buf, type, label = '') {
  const ext = IMG_EXT[String(type).split(';')[0]]
  if (!ext) throw Object.assign(Error('PNG·JPG·WEBP·GIF·BMP 그림만 올릴 수 있어요.'), {status: 400})
  if (buf.length > 20 * 1024 * 1024) throw Object.assign(Error('그림이 너무 커요(20MB 이하).'), {status: 400})
  fs.mkdirSync(ASSET_DIR, {recursive: true})
  const id = newId()
  const src = path.join(ASSET_DIR, id + '_src' + ext)
  fs.writeFileSync(src, buf)
  try {
    const r = await runMedia(['cutout', '--in', src, '--out', path.join(ASSET_DIR, id + '.png')])
    const meta = {label: String(label).slice(0, 60), method: r.method, aspect: +(r.width / r.height).toFixed(4),
      full_aspect: +(r.full_width / r.full_height).toFixed(4), at: Date.now()}
    fs.writeFileSync(path.join(ASSET_DIR, id + '.json'), JSON.stringify(meta))
    return {name: id + '.png', full: id + '_full.png', ...meta}
  } finally { fs.rmSync(src, {force: true}) }
}
export function removeAsset(name) {
  const id = path.basename(String(name)).replace(/\.png$/, '')
  if (!/^[a-f0-9]{8}$/.test(id)) throw Object.assign(Error('없는 그림이에요.'), {status: 404})
  for (const f of [id + '.png', id + '_full.png', id + '.json']) fs.rmSync(path.join(ASSET_DIR, f), {force: true})
}

// 꾸미기 공간 기본값 (마지막으로 "모든 클립에 적용"한 설정을 새 클립에도 쓴다)
const BAND_DEFAULT_FILE = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'data', 'band_default.json')
function bandDefault() { try { return JSON.parse(fs.readFileSync(BAND_DEFAULT_FILE, 'utf8')) } catch { return null } }

export class Projects {
  constructor(dir, ai) {
    this.dir = dir
    this.ai = ai
    this.items = new Map()
    this.tasks = new Map() // id → AbortController
    this.renderQueue = Promise.resolve()
    fs.mkdirSync(dir, {recursive: true})
    for (const name of fs.readdirSync(dir)) {
      try {
        const p = JSON.parse(fs.readFileSync(path.join(dir, name, 'project.json'), 'utf8'))
        // 엔진이 꺼질 때 진행 중이던 작업은 멈춘 것으로 표시
        if (p.task?.running) p.task = {...p.task, running: false, error: '엔진이 다시 시작되어 작업이 멈췄어요.'}
        for (const c of p.clips || []) {
          c.segBusy = false
          c.planBusy = false
          c.suggestBusy = false
          c.dynBusy = false
          if (['working', 'queued'].includes(c.render?.status)) c.render = {status: 'error', error: '엔진이 다시 시작되어 멈췄어요.'}
        }
        for (const k of p.combos || []) if (['working', 'queued'].includes(k.render?.status)) k.render = {status: 'error', error: '엔진이 다시 시작되어 멈췄어요.'}
        this.items.set(p.id, p)
      } catch {}
    }
  }

  folder(id, ...rest) { return path.join(this.dir, id, ...rest) }

  save(p) {
    p.updatedAt = Date.now()
    fs.mkdirSync(this.folder(p.id), {recursive: true})
    const f = this.folder(p.id, 'project.json')
    const text = JSON.stringify(p)
    // Windows에서는 백신·검색 색인이 파일을 잠깐 잡고 있으면 바꾸기가 실패한다(EPERM/EBUSY).
    // 잠깐씩 기다리며 다시 해 보고, 그래도 안 되면 직접 덮어쓰고, 그것도 안 되면 나중에 다시 저장한다.
    // (내용은 메모리에 있으니 저장이 늦어도 작업은 멈추지 않는다)
    for (let i = 0; i < 6; i++) {
      try {
        fs.writeFileSync(f + '.tmp', text)
        fs.renameSync(f + '.tmp', f)
        return
      } catch (e) {
        if (!['EPERM', 'EBUSY', 'EACCES'].includes(e.code)) throw e
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 40 * (i + 1))
      }
    }
    try { fs.writeFileSync(f, text); return } catch {}
    console.error(`[경고] ${p.id} 저장이 잠시 막혀 있어요. 곧 다시 저장할게요.`)
    clearTimeout(this.retry?.[p.id])
    ;(this.retry ||= {})[p.id] = setTimeout(() => { try { this.save(p) } catch {} }, 2000)
  }

  list() {
    return [...this.items.values()].sort((a, b) => b.updatedAt - a.updatedAt).map(p => ({
      id: p.id, title: p.vod.title, streamer: p.vod.streamer, thumb: p.vod.thumb, duration: p.vod.duration,
      clips: p.clips.length, updatedAt: p.updatedAt, running: !!p.task?.running,
    }))
  }

  get(id) {
    const p = this.items.get(id)
    if (!p) throw Object.assign(Error('없는 프로젝트예요.'), {status: 404})
    return p
  }

  async create(url) {
    const id = parseVodUrl(url)
    if (!id) throw Object.assign(Error('SOOP 다시보기 주소를 넣어 주세요. 예: https://vod.sooplive.com/player/123456789'), {status: 400})
    if (this.items.has(id)) return this.items.get(id)
    const vod = await getVod(id)
    const p = {id, url: `https://vod.sooplive.com/player/${id}`, vod, createdAt: Date.now(), task: null, candidates: [], clips: []}
    this.items.set(id, p)
    this.save(p)
    return p
  }

  remove(id) {
    this.cancel(id)
    this.items.delete(id)
    fs.rmSync(this.folder(id), {recursive: true, force: true})
  }

  async fresh(p) {
    if (Date.now() - (p.vod.fetchedAt || 0) < REFRESH_MS) return p.vod
    const v = await getVod(p.id)
    p.vod = v
    this.save(p)
    return v
  }

  signals(id) {
    const f = this.folder(id, 'signals.json')
    return fs.existsSync(f) ? JSON.parse(fs.readFileSync(f, 'utf8')) : null
  }

  cancel(id) {
    this.tasks.get(id)?.abort()
    this.tasks.delete(id)
  }

  setTask(p, patch) {
    p.task = {...(p.task || {}), ...patch}
    this.save(p)
  }

  // ---------------------------------------------------------------- 분석
  analyze(id, {count, topic} = {}) {
    const p = this.get(id)
    if (p.task?.running) throw Object.assign(Error('이미 분석 중이에요.'), {status: 409})
    const ctl = new AbortController()
    this.tasks.set(id, ctl)
    this.setTask(p, {kind: 'analyze', running: true, step: '준비 중', progress: 0, error: null, startedAt: Date.now()})
    topic = String(topic || '').trim().slice(0, 200)
    p.topic = topic || null
    this.runAnalyze(p, {count, topic}, ctl.signal).then(
      () => this.setTask(p, {running: false, step: '완료', progress: 1, doneAt: Date.now()}),
      e => this.setTask(p, {running: false, error: ctl.signal.aborted ? '취소했어요.' : e.message}),
    ).finally(() => { if (this.tasks.get(id) === ctl) this.tasks.delete(id) })
    return p
  }

  async runAnalyze(p, {count, topic}, signal) {
    const vod = await this.fresh(p)
    const check = () => { if (signal.aborted) throw Error('취소됨') }
    // 1) 채팅과 소리 크기를 동시에 (주제가 있으면 영상 훑어보기도 같이)
    let chatP = 0, loudP = 0, scanP = 0
    const report = () => this.setTask(p, topic
      ? {step: '채팅·소리 분석 + 주제 찾으려고 영상 훑어보는 중', progress: 0.35 * (chatP * 0.2 + loudP * 0.4 + scanP * 0.4)}
      : {step: '채팅·소리 분석 중', progress: 0.3 * (chatP * 0.4 + loudP * 0.6)})
    const scanJob = topic ? this.scanVod(p, vod, x => { scanP = x; report() }, signal) : null
    const chatFile = this.folder(p.id, 'chat.json')
    const chatJob = fs.existsSync(chatFile) ? Promise.resolve(JSON.parse(fs.readFileSync(chatFile, 'utf8')))
      : getChat(vod, x => { chatP = x; report() }).then(c => { fs.writeFileSync(chatFile, JSON.stringify(c)); return c }, () => [])
    const loudFile = this.folder(p.id, 'loudness.json')
    const loudJob = fs.existsSync(loudFile) ? Promise.resolve(JSON.parse(fs.readFileSync(loudFile, 'utf8'))) : (async () => {
      const all = []
      for (const [i, f] of vod.files.entries()) {
        check()
        const out = this.folder(p.id, `loud_${i}.json`)
        if (!f.audio) { all.push(...new Array(Math.ceil(f.duration)).fill(-120)); continue }
        // 지난번에 끝까지 잰 파트는 다시 재지 않는다(분석이 중간에 끊겼다 다시 할 때)
        let done = null
        try { done = JSON.parse(fs.readFileSync(out, 'utf8')) } catch {}
        if (done?.length >= Math.floor(f.duration) - 2) {
          while (all.length < Math.floor(f.offset)) all.push(-120)
          all.push(...done.slice(0, Math.ceil(f.duration)))
          loudP = (i + 1) / vod.files.length; report()
          continue
        }
        await runMedia(['loudness', '--url', f.audio, '--out', out], {signal, onProgress: x => { loudP = (i + x) / vod.files.length; report() }})
        const arr = JSON.parse(fs.readFileSync(out, 'utf8'))
        while (all.length < Math.floor(f.offset)) all.push(-120)
        all.push(...arr.slice(0, Math.ceil(f.duration)))
      }
      fs.writeFileSync(loudFile, JSON.stringify(all))
      return all
    })().catch(e => { if (signal.aborted) throw e; return [] })
    const [chat, loud, scan] = await Promise.all([chatJob, loudJob, scanJob])
    check()
    const sig = signals(vod.duration, chat, loud)
    fs.writeFileSync(this.folder(p.id, 'signals.json'), JSON.stringify(sig))
    let bounds = vod.files.map(f => ({start: f.offset, end: f.offset + f.duration}))
    let base = 0.3
    if (topic) {
      // 2) 훑어본 장면 중 주제에 맞는 곳만 남긴다
      const t = await this.topicRanges(p, scan, chat, topic, signal)
      check()
      p.topicNote = t.note
      if (!t.ranges.length) throw Error(`"${topic}"에 맞는 장면을 영상에서 찾지 못했어요. 주제를 조금 다르게 적어 보세요.`)
      bounds = t.ranges
      base = 0.45
      if (!count) {
        const total = t.ranges.reduce((s, r) => s + r.end - r.start, 0)
        count = Math.max(3, Math.min(20, Math.round(total / 420)))
      }
    }
    // 이미 만든 클립과 겹치는 후보는 빼고 새로 고른다
    const cands = pickCandidates(sig, vod.duration, {count, bounds, only: !!topic, exclude: p.clips.map(k => ({start: k.start, end: k.end}))})
    p.candidates = cands.map(c => ({id: newId(), ...c, status: 'pending'}))
    this.setTask(p, {step: `AI가 후보 ${p.candidates.length}곳을 보고 듣는 중`, progress: base, total: p.candidates.length, done: 0})
    if (!p.candidates.length) return

    // 2) 후보마다 Astra 검토 (동시에 3개까지)
    let done = 0
    await Promise.all(p.candidates.map(async c => {
      try {
        check()
        const r = await this.reviewRange(p, c.start, c.end, {chat, signal, topic})
        check()
        c.status = 'done'
        c.review = r
        if (r.good && r.score >= 5) p.clips.push({...this.makeClip(r, c.id), topic: topic || null})
        p.clips.sort((a, b) => (b.score ?? 0) - (a.score ?? 0))
      } catch (e) {
        if (signal.aborted) return
        c.status = 'error'
        c.error = e.message
      } finally {
        done++
        this.setTask(p, {step: `AI가 후보 ${p.candidates.length}곳을 보고 듣는 중 (${done}/${p.candidates.length})`, progress: base + (1 - base) * done / p.candidates.length, done})
      }
    }))
    check()
    const errs = p.candidates.filter(c => c.status === 'error')
    if (errs.length === p.candidates.length) throw Error('AI 검토에 모두 실패했어요: ' + errs[0].error)
  }

  // 구간을 Astra에 보여 주고 결과를 받는다
  // 주제로 찾기 1단계: 영상 전체를 일정 간격으로 한 장씩 (장면은 다음에도 다시 쓴다)
  async scanVod(p, vod, onProgress, signal) {
    const spacing = Math.round(Math.min(180, Math.max(45, vod.duration / 320)))
    const dir = this.folder(p.id, 'scan_' + spacing)
    fs.mkdirSync(dir, {recursive: true})
    const points = []
    for (const f of vod.files) for (let t = spacing / 2; t < f.duration - 3; t += spacing) points.push({id: points.length + 1, file: f, local: t, t: f.offset + t})
    let done = 0
    for (const f of vod.files) {
      const mine = points.filter(x => x.file === f)
      if (!mine.length) continue
      const url = f.quality['540'] || Object.values(f.quality)[0]
      try {
        await runMedia(['scan', '--url', url, '--times', mine.map(x => x.local.toFixed(1)).join(','), '--ids', mine.map(x => x.id).join(','), '--out', dir],
          {signal, onProgress: x => onProgress((done + x * mine.length) / points.length)})
      } catch (e) { if (signal.aborted) throw e; console.warn('[주제] 훑어보기 실패:', e.message) }
      done += mine.length
      onProgress(done / points.length)
    }
    return {dir, spacing, points: points.filter(x => fs.existsSync(path.join(dir, `s${String(x.id).padStart(5, '0')}.jpg`))).map(({file, ...x}) => ({...x, fEnd: file.offset + file.duration, fStart: file.offset}))}
  }

  // 주제로 찾기 2단계: AI가 장면 격자(16장씩)를 보고 주제에 맞는 번호를 고른다 → 맞는 구간 목록
  async topicRanges(p, scan, chat, topic, signal) {
    const cacheFile = this.folder(p.id, 'topic.json')
    let cache = null
    try { cache = JSON.parse(fs.readFileSync(cacheFile, 'utf8')) } catch {}
    let matches, note
    if (cache?.topic === topic && cache.spacing === scan.spacing && cache.n === scan.points.length) ({matches, note} = cache)
    else {
      const chats = chat.filter(c => c.kind === 'chat' && c.m)
      const near = t => chats.filter(c => c.t >= t - 20 && c.t <= t + 40).slice(0, 5).map(c => c.m.slice(0, 25))
      const per = 64, batches = []
      for (let i = 0; i < scan.points.length; i += per) batches.push(scan.points.slice(i, i + per))
      const work = this.folder(p.id, 'work', newId())
      fs.mkdirSync(work, {recursive: true})
      matches = []; const notes = []
      let done = 0
      this.setTask(p, {step: `AI가 "${topic.slice(0, 30)}"에 맞는 장면을 고르는 중 (0/${scan.points.length})`, progress: 0.35})
      try {
        let next = 0
        const lane = async k => {
          while (next < batches.length) {
            const b = batches[next++]
            if (signal.aborted) throw Error('취소됨')
            const sheets = []
            for (let i = 0; i < b.length; i += 16) {
              const out = path.join(work, `sheet_${b[i].id}.jpg`)
              await runMedia(['sheet', '--dir', scan.dir, '--ids', b.slice(i, i + 16).map(x => x.id).join(','), '--out', out])
              sheets.push(out)
            }
            const r = await this.ai.topicScan({topic, sheets, items: b.map(x => ({id: x.id, t: x.t, chat: near(x.t)})), lane: k})
            matches.push(...r.matches)
            if (r.note) notes.push(r.note)
            done += b.length
            this.setTask(p, {step: `AI가 "${topic.slice(0, 30)}"에 맞는 장면을 고르는 중 (${done}/${scan.points.length})`, progress: 0.35 + 0.1 * done / scan.points.length})
          }
        }
        await Promise.all([lane(0), lane(1)])
      } finally { fs.rmSync(work, {recursive: true, force: true}) }
      note = notes.join(' / ').slice(0, 400)
      fs.writeFileSync(cacheFile, JSON.stringify({topic, spacing: scan.spacing, n: scan.points.length, matches, note}))
    }
    // 맞는 장면 앞뒤로 간격의 0.75배씩 넓혀 구간으로 만들고 붙어 있는 것끼리 합친다 (파트 경계는 넘지 않는다)
    const set = new Set(matches)
    const pad = scan.spacing * 0.75
    const ranges = []
    for (const x of scan.points.filter(x => set.has(x.id)).sort((a, b) => a.t - b.t)) {
      const r = {start: Math.max(x.fStart, x.t - pad), end: Math.min(x.fEnd, x.t + pad), fEnd: x.fEnd}
      const last = ranges.at(-1)
      if (last && last.fEnd === r.fEnd && r.start <= last.end + 1) last.end = Math.max(last.end, r.end)
      else ranges.push(r)
    }
    return {ranges: ranges.map(({start, end}) => ({start: +start.toFixed(1), end: +end.toFixed(1)})), note}
  }

  async reviewRange(p, start, end, {chat, signal, fixed = false, topic = null} = {}) {
    const vod = await this.fresh(p)
    const loc = locate(vod, start)
    const url = loc.file.quality['540'] || loc.file.quality['720'] || Object.values(loc.file.quality)[0]
    const work = this.folder(p.id, 'work', newId())
    const len = end - start
    try {
      const s = await runMedia(['sample', '--url', url, '--start', String(loc.local), '--end', String(loc.local + len),
        '--frames', String(Math.max(6, Math.min(14, Math.round(len / 6)))), '--width', '512', '--out', work, '--audio'], {signal})
      // 파트 안 시간 → 전체 시간
      const frames = s.frames.map(f => ({...f, t: f.t + loc.file.offset}))
      if (!chat) { const f = this.folder(p.id, 'chat.json'); chat = fs.existsSync(f) ? JSON.parse(fs.readFileSync(f, 'utf8')) : [] }
      return await this.ai.review({start, end, frames, audio: s.audio, chat: chatSample(chat, start, end), vod, fixed, topic})
    } finally { fs.rmSync(work, {recursive: true, force: true}) }
  }

  makeClip(r, candidate = null) {
    return {...structuredClone(CLIP_DEFAULTS), id: newId(), candidate, score: r.score, reason: r.reason,
      start: r.start, end: r.end, title: r.title, description: r.description, hashtags: r.hashtags,
      layout: r.layout, crop_x: r.crop_x, cam: r.cam, game: r.game, band: bandDefault(), render: null, createdAt: Date.now()}
  }

  clip(p, cid) {
    const c = p.clips.find(x => x.id === cid)
    if (!c) throw Object.assign(Error('없는 클립이에요.'), {status: 404})
    return c
  }

  // 사용자가 직접 고른 구간으로 클립 만들기. ai=true면 제목·화면 구성을 AI가 채운다
  async addClip(id, {start, end, ai = true}) {
    const p = this.get(id)
    start = Math.max(0, Number(start)); end = Math.min(p.vod.duration, Number(end))
    if (!(end - start >= 3)) throw Object.assign(Error('구간이 너무 짧아요(3초 이상).'), {status: 400})
    if (end - start > 180) throw Object.assign(Error('쇼츠 구간은 3분 이하로 정해 주세요.'), {status: 400})
    let c
    if (ai) {
      const r = await this.reviewRange(p, start, end, {fixed: true})
      c = this.makeClip({...r, start, end})
    } else c = this.makeClip({start, end, title: '', description: '', hashtags: [], layout: 'crop', crop_x: 0.5, cam: null, game: CLIP_DEFAULTS.game, score: null, reason: '직접 고른 구간'})
    c.manual = true
    p.clips.unshift(c)
    this.save(p)
    return c
  }

  updateClip(id, cid, patch) {
    const p = this.get(id)
    const c = this.clip(p, cid)
    for (const k of EDITABLE) if (k in patch) c[k] = patch[k]
    if ('segments' in patch) c.segEdited = true
    // 편집 계획을 직접 고쳤으면(옵션 켜고 끄기 제외) 다시 만들 때 AI가 덮어쓰지 않는다
    if (patch.edit && patch.editTouched) c.edit.edited = true
    c.start = Math.max(0, Number(c.start)); c.end = Math.min(p.vod.duration, Number(c.end))
    if (c.end - c.start < 1) c.end = c.start + 1
    this.save(p)
    return c
  }

  // 꾸미기 공간 설정을 이 프로젝트의 모든 클립에 적용하고, 새 클립의 기본값으로도 저장한다
  applyBandAll(id, band) {
    const p = this.get(id)
    const b = band && typeof band === 'object' ? structuredClone(band) : null
    for (const c of p.clips) c.band = structuredClone(b)
    fs.mkdirSync(path.dirname(BAND_DEFAULT_FILE), {recursive: true})
    fs.writeFileSync(BAND_DEFAULT_FILE, JSON.stringify(b))
    this.save(p)
    return {count: p.clips.length}
  }

  // 완성된 쇼츠 목록 (모두 내려받기용): 파일 경로와 저장할 이름
  doneFiles(id) {
    const p = this.get(id)
    const used = new Set()
    const out = []
    for (const c of [...p.clips].reverse().concat([...(p.combos || [])].reverse())) {
      if (c.render?.status !== 'done' || !c.render.file) continue
      const file = this.folder(id, 'out', c.render.file)
      if (!fs.existsSync(file)) continue
      let base = (c.title || 'shorts').replace(/[\\/:*?"<>|]/g, '').trim().slice(0, 60) || 'shorts'
      let name = base + '.mp4', k = 2
      while (used.has(name)) name = `${base} (${k++}).mp4`
      used.add(name)
      out.push({file, name})
    }
    return out
  }

  deleteClip(id, cid) {
    const p = this.get(id)
    const c = this.clip(p, cid)
    p.clips = p.clips.filter(x => x !== c)
    for (const f of [c.render?.file, c.prevFile]) if (f) fs.rmSync(this.folder(id, 'out', f), {force: true})
    this.save(p)
  }

  // 클립 구간의 말소리를 자막으로 (다시보기 전체 시간 기준으로 저장)
  async subtitles(id, cid) {
    const p = this.get(id)
    const c = this.clip(p, cid)
    if (c.segBusy) throw Object.assign(Error('자막을 만드는 중이에요.'), {status: 409})
    c.segBusy = true
    this.save(p)
    const vod = await this.fresh(p)
    const loc = locate(vod, c.start)
    const url = loc.file.quality['540'] || Object.values(loc.file.quality)[0]
    const len = Math.min(c.end, loc.file.offset + loc.file.duration) - c.start
    const work = this.folder(p.id, 'work', newId())
    try {
      const s = await runMedia(['sample', '--url', url, '--start', String(loc.local), '--end', String(loc.local + len), '--frames', '0', '--out', work, '--audio'])
      if (!s.audio) throw Error('이 구간에서 소리를 찾지 못했어요.')
      const sounds = c.sub_sounds === 'off' ? 'off' : 'literal'
      const segs = await this.ai.subtitles({audio: s.audio, seconds: s.audio_seconds, title: c.title, sounds})
      c.segments = segs.map(x => ({start: +(x.start + c.start).toFixed(2), end: +(x.end + c.start).toFixed(2), text: x.text, ...(x.sound ? {sound: true} : {})}))
      c.segRange = [c.start, c.end]
      c.segSounds = sounds
      c.segEdited = false
      // 자막이 바뀌면 강조 단어 계획도 다시 세워야 한다
      if (c.edit && !c.edit.edited) c.edit.range = null
      return c
    } finally {
      c.segBusy = false
      this.save(p)
      fs.rmSync(work, {recursive: true, force: true})
    }
  }

  // 쇼츠 편집 계획: Astra가 클립을 보고 들으며 컷·줌·강조·효과 자막·효과음·훅·티저를 정한다
  async plan(id, cid) {
    const p = this.get(id)
    const c = this.clip(p, cid)
    if (c.planBusy) throw Object.assign(Error('편집 계획을 만드는 중이에요.'), {status: 409})
    if (!c.segments?.length && c.subtitles !== false) await this.subtitles(id, cid)
    c.planBusy = true
    this.save(p)
    const vod = await this.fresh(p)
    const loc = locate(vod, c.start)
    const end = Math.min(c.end, loc.file.offset + loc.file.duration)
    const len = end - c.start
    const work = this.folder(p.id, 'work', newId())
    try {
      const s = await runMedia(['sample', '--url', loc.file.quality['540'] || Object.values(loc.file.quality)[0], '--start', String(loc.local), '--end', String(loc.local + len),
        '--frames', String(Math.max(8, Math.min(16, Math.round(len / 3.5)))), '--width', '512', '--out', work, '--audio'])
      const frames = s.frames.map(f => ({...f, t: f.t + loc.file.offset}))
      const segments = (c.segments || []).filter(x => x.end > c.start && x.start < end)
      const plan = await this.ai.plan({start: c.start, seconds: s.audio_seconds || len, frames, audio: s.audio, segments, silences: s.silences || [], title: c.title, layout: effLayout(c), chat: this.chats(p.id, c.start - 15, end + 2)})
      // 강조 단어는 자막에 붙여 둔다 (자막을 고쳐도 같이 따라가게)
      for (const seg of c.segments || []) { delete seg.em; delete seg.color }
      for (const em of plan.emphasis) {
        const seg = segments[em.index]
        if (seg) { seg.em = [...(seg.em || []), em.word]; seg.color = em.color }
      }
      const prev = c.edit || {}
      c.edit = {on: prev.on !== false, opts: {...EDIT_OPTS, ...(prev.opts || {})}, hook: plan.hook, outro: plan.outro, teaser: plan.teaser, cuts: plan.cuts, zooms: plan.zooms,
        captions: plan.captions, sfx: plan.sfx, effects: plan.effects, chats: plan.chats, bgm: prev.bgm ?? null, bar_color: prev.bar_color ?? null,
        range: [c.start, c.end], edited: false, at: Date.now()}
      return c
    } finally {
      c.planBusy = false
      this.save(p)
      fs.rmSync(work, {recursive: true, force: true})
    }
  }

  // 시청자 채팅 (다시보기 절대 시각). from~to 안의 일반 채팅만
  chats(id, from, to, max = 80) {
    const f = this.folder(id, 'chat.json')
    if (!fs.existsSync(f)) return []
    if (this._chat?.id !== id || this._chat.mtime !== fs.statSync(f).mtimeMs) this._chat = {id, mtime: fs.statSync(f).mtimeMs, list: JSON.parse(fs.readFileSync(f, 'utf8'))}
    const inWin = this._chat.list.filter(c => c.kind === 'chat' && c.m && c.t >= from && c.t <= to)
    if (inWin.length <= max) return inWin
    const step = inWin.length / max
    return Array.from({length: max}, (_, k) => inWin[Math.floor(k * step)])
  }

  // 역동적 자막: AI가 말투·감정·상황을 듣고 보며 자막마다 움직임·크기·색·기울기를 정한다
  async dynamic(id, cid) {
    const p = this.get(id)
    const c = this.clip(p, cid)
    if (c.dynBusy) throw Object.assign(Error('역동적 자막을 만드는 중이에요.'), {status: 409})
    if (!c.segments?.length) await this.subtitles(id, cid)
    if (!c.segments?.length) throw Object.assign(Error('받아쓸 말소리가 없어서 역동적 자막을 만들 수 없어요.'), {status: 400})
    c.dynBusy = true
    this.save(p)
    const vod = await this.fresh(p)
    const loc = locate(vod, c.start)
    const end = Math.min(c.end, loc.file.offset + loc.file.duration)
    const len = end - c.start
    const work = this.folder(p.id, 'work', newId())
    try {
      const s = await runMedia(['sample', '--url', loc.file.quality['540'] || Object.values(loc.file.quality)[0], '--start', String(loc.local), '--end', String(loc.local + len),
        '--frames', String(Math.max(6, Math.min(12, Math.round(len / 4)))), '--width', '448', '--out', work, '--audio'])
      const frames = s.frames.map(f => ({...f, t: f.t + loc.file.offset}))
      const segments = c.segments.filter(x => x.end > c.start && x.start < end)
      const map = await this.ai.dynamic({start: c.start, seconds: s.audio_seconds || len, frames, audio: s.audio, segments})
      segments.forEach((seg, i) => { const d = map.get(i); if (d) seg.dyn = d; else delete seg.dyn })
      c.sub_dynamic = true
      return c
    } finally {
      c.dynBusy = false
      this.save(p)
      fs.rmSync(work, {recursive: true, force: true})
    }
  }

  // 지금 재생 위치 앞뒤 몇 초를 AI가 보고 들으며 요청한 종류(컷·줌·효과 자막·효과음·화면 효과)를 넣는다
  async suggest(id, cid, {t, kinds} = {}) {
    const p = this.get(id)
    const c = this.clip(p, cid)
    kinds = (Array.isArray(kinds) ? kinds : [kinds]).filter(k => SUGGEST_KINDS.includes(k))
    if (!kinds.length) kinds = [...SUGGEST_KINDS]
    if (c.suggestBusy) throw Object.assign(Error('AI가 이미 이 클립을 보고 있어요. 잠시만 기다려 주세요.'), {status: 409})
    const vod = await this.fresh(p)
    const loc = locate(vod, c.start)
    const clipEnd = Math.min(c.end, loc.file.offset + loc.file.duration)
    const focus = Math.min(clipEnd - 0.3, Math.max(c.start, Number(t) || c.start))
    // 지금 위치 2.5초 전 ~ 4.5초 뒤 (클립 안)
    let a = Math.max(c.start, focus - 2.5), b = Math.min(clipEnd, focus + 4.5)
    if (b - a < 3) { a = Math.max(c.start, b - 3); b = Math.min(clipEnd, a + 3) }
    c.suggestBusy = true
    this.save(p)
    const work = this.folder(p.id, 'work', newId())
    try {
      const off = loc.file.offset
      const s = await runMedia(['sample', '--url', loc.file.quality['540'] || Object.values(loc.file.quality)[0], '--start', String(a - off), '--end', String(b - off),
        '--frames', '6', '--width', '512', '--out', work, '--audio'])
      const frames = s.frames.map(f => ({...f, t: f.t + off}))
      const e = c.edit || {}
      const rel = x => (x - a).toFixed(1)
      const near = (x, y) => y > a - 1 && x < b + 1
      const existing = [
        ...(e.cuts || []).filter(x => near(x.start, x.end)).map(x => `컷 ${rel(x.start)}~${rel(x.end)}`),
        ...(e.zooms || []).filter(x => near(x.start, x.end)).map(x => `줌 ${rel(x.start)}~${rel(x.end)}`),
        ...(e.captions || []).filter(x => near(x.start, x.end)).map(x => `효과 자막 "${x.text}" ${rel(x.start)}~${rel(x.end)}`),
        ...(e.sfx || []).filter(x => near(x.t, x.t)).map(x => `효과음 ${x.kind} ${rel(x.t)}`),
        ...(e.effects || []).filter(x => near(x.start, x.end)).map(x => `화면 효과 ${x.kind} ${rel(x.start)}~${rel(x.end)}`),
        ...(e.chats || []).filter(x => near(x.start, x.end)).map(x => `채팅 "${x.text}" ${rel(x.start)}~${rel(x.end)}`),
      ]
      const segments = (c.segments || []).filter(x => x.end > a && x.start < b)
      const r = await this.ai.suggest({start: a, seconds: s.audio_seconds || b - a, focus: focus - a, frames, audio: s.audio, segments, existing, layout: effLayout(c), kinds, chat: this.chats(p.id, a - 15, b + 2, 50)})
      // 최신 상태에 더한다 (기다리는 동안 사용자가 고쳤을 수 있다)
      const ed = c.edit || (c.edit = {on: true, opts: {...EDIT_OPTS}})
      if (!ed.range) ed.range = [c.start, c.end]
      for (const k of ['cuts', 'zooms', 'captions', 'sfx', 'effects', 'chats']) ed[k] = [...(ed[k] || []), ...r[k]]
      const added = {cuts: r.cuts.length, zooms: r.zooms.length, captions: r.captions.length, sfx: r.sfx.length, effects: r.effects.length, chats: r.chats.length}
      if (Object.values(added).some(Boolean)) ed.edited = true
      ed.on = true
      return {edit: ed, added}
    } finally {
      c.suggestBusy = false
      this.save(p)
      fs.rmSync(work, {recursive: true, force: true})
    }
  }

  // 원본 한 장면 (화면 구성 편집용)
  async frame(id, t) {
    const p = this.get(id)
    t = Math.max(0, Math.min(p.vod.duration - 0.5, Number(t) || 0))
    const name = `f_${Math.round(t * 10)}.jpg`
    const file = this.folder(id, 'frames', name)
    if (fs.existsSync(file)) return file
    const vod = await this.fresh(p)
    const loc = locate(vod, t)
    const work = this.folder(id, 'work', newId())
    try {
      const s = await runMedia(['sample', '--url', loc.file.quality['720'] || Object.values(loc.file.quality)[0], '--start', String(loc.local), '--end', String(loc.local + 0.2), '--frames', '1', '--width', '960', '--out', work])
      if (!s.frames[0]) throw Error('장면을 읽지 못했어요.')
      fs.mkdirSync(path.dirname(file), {recursive: true})
      // 같은 장면을 동시에 두 번 요청하면 이미 다른 쪽이 옮겨 놨을 수 있다 (Windows는 이때 EPERM)
      try { fs.renameSync(s.frames[0].path, file) } catch (e) { if (!fs.existsSync(file)) fs.copyFileSync(s.frames[0].path, file) }
      return file
    } finally { fs.rmSync(work, {recursive: true, force: true}) }
  }

  // ---------------------------------------------------------------- 렌더링 (한 번에 하나씩)
  render(id, cid) {
    const p = this.get(id)
    const c = this.clip(p, cid)
    if (c.render?.status === 'working' || c.render?.status === 'queued') throw Object.assign(Error('이미 만드는 중이에요.'), {status: 409})
    if (c.render?.file) c.prevFile = c.render.file
    c.render = {status: 'queued', progress: 0}
    this.save(p)
    this.renderQueue = this.renderQueue.then(() => this.runRender(p, c).catch(e => {
      c.render = {status: 'error', error: e.message}
      this.save(p)
    }))
    return c
  }

  // 렌더 전에 자막·편집 계획이 모자라면 먼저 만든다. st: 진행 상태를 적을 곳
  async prepareClip(p, c, st) {
    const covered = c.segRange && c.segRange[0] <= c.start + 0.5 && c.segRange[1] >= c.end - 0.5
    if (c.subtitles && (!c.segments?.length || !covered) && !c.segEdited) {
      st.step = `AI가 자막을 받아쓰는 중${st.prefix || ''}`
      this.save(p)
      await this.subtitles(p.id, c.id)
    }
    const ed = c.edit || (c.edit = {on: true, opts: {...EDIT_OPTS}})
    const planned = ed.range && ed.range[0] <= c.start + 0.5 && ed.range[1] >= c.end - 0.5
    if (ed.on !== false && !planned && !ed.edited) {
      st.step = `AI가 쇼츠 편집을 계획하는 중${st.prefix || ''}`
      this.save(p)
      await this.plan(p.id, c.id)
    }
  }

  // 클립 하나의 렌더 설정. piece={first,last}면 모음 쇼츠의 한 조각 (제목·진행 바는 모음 전체에서 한 번만)
  async clipSpec(p, c, work, out, piece = null) {
    const vod = await this.fresh(p)
    const loc = locate(vod, c.start)
    const end = Math.min(c.end, loc.file.offset + loc.file.duration)
    let clip = {...c, end}
    if (piece) {
      const o = {...EDIT_OPTS, ...(c.edit?.opts || {})}
      clip = {...clip, show_title: false, edit: c.edit && {...c.edit, opts: {...o, progress: false, hook: piece.first && o.hook, teaser: piece.first && o.teaser, outro: piece.last && o.outro}}}
    }
    const tl = buildTimeline(clip)
    const ass = path.join(work, 'sub.ass')
    fs.writeFileSync(ass, buildAss(clip, tl, {font: fontName(), reserveTitle: piece?.title || null}))
    const off = loc.file.offset
    const spec = {
      url: loc.file.quality['1080'] || loc.file.quality['720'] || Object.values(loc.file.quality)[0],
      shots: tl.shots.map(x => ({start: +(x.start - off).toFixed(3), end: +(x.end - off).toFixed(3), zoom: x.zoom})),
      layout: c.layout, crop_x: c.crop_x, cam: c.cam, game: c.game, split_ratio: c.split_ratio, fit_y: c.fit_y,
      ass, fontsdir, sfx: sfxEvents(clip, tl), sfxdir, normalize: true, out,
      effects: effectEvents(clip, tl),
    }
    // 배경 음악 (bgm 폴더에 넣은 파일)
    const bgms = bgmList()
    const ed2 = clip.edit || {}
    if (ed2.on !== false && ed2.opts?.bgm !== false && ed2.bgm && bgms.includes(ed2.bgm)) {
      spec.bgm = path.join(BGM_DIR, ed2.bgm)
      spec.bgm_db = Number(ed2.bgm_db) || -30
    }
    // 위/아래 꾸미기 공간 (배경·로고는 렌더러가 그리고, 글자는 자막 파일에 들어 있다)
    const {bh, pos} = bandArea(clip)
    if (bh) {
      const b = clip.band
      const logo = b.logo ? assetPath(b.cutout === false ? b.logo.replace(/\.png$/, '_full.png') : b.logo) : null
      spec.band = {pos, h: bh, bg: hexColor(b.bg) || '#111111', bg2: hexColor(b.bg2), logo: logo && fs.existsSync(logo) ? logo : null,
        logo_pos: b.logo_pos || 'left', logo_size: Number(b.logo_size) || 0.8}
    }
    if (spec.layout === 'split' && !spec.cam) spec.layout = 'crop'
    fs.writeFileSync(path.join(work, 'spec.json'), JSON.stringify(spec))
    return spec
  }

  async runRender(p, c) {
    if (!p.clips.includes(c)) return
    c.render = {status: 'working', progress: 0, step: '준비 중'}
    this.save(p)
    await this.prepareClip(p, c, c.render)
    const outDir = this.folder(p.id, 'out')
    const work = this.folder(p.id, 'work', newId())
    fs.mkdirSync(outDir, {recursive: true})
    fs.mkdirSync(work, {recursive: true})
    const name = `${c.id}_${Date.now().toString(36)}.mp4`
    await this.clipSpec(p, c, work, path.join(outDir, name))
    c.render.step = '영상 만드는 중'
    this.save(p)
    let lastSave = 0
    try {
      const r = await runMedia(['render', '--spec', path.join(work, 'spec.json')], {onProgress: x => {
        c.render.progress = x
        if (Date.now() - lastSave > 700) { lastSave = Date.now(); this.save(p) }
      }})
      const old = c.prevFile
      delete c.prevFile
      c.render = {status: 'done', progress: 1, file: name, seconds: r.seconds, encoder: r.encoder, shots: r.shots, at: Date.now()}
      if (old && old !== name) fs.rmSync(path.join(outDir, old), {force: true})
      this.save(p)
    } finally { fs.rmSync(work, {recursive: true, force: true}) }
  }

  // ---------------------------------------------------------------- 모음 쇼츠 (여러 클립 → 쇼츠 하나)
  combo(p, kid) {
    const k = (p.combos || []).find(x => x.id === kid)
    if (!k) throw Object.assign(Error('없는 모음 쇼츠예요.'), {status: 404})
    return k
  }

  addCombo(id, {clips = [], title} = {}) {
    const p = this.get(id)
    const ids = clips.filter(cid => p.clips.some(c => c.id === cid))
    if (ids.length < 2) throw Object.assign(Error('클립을 2개 이상 골라 주세요.'), {status: 400})
    const first = p.clips.find(c => c.id === ids[0])
    const k = {id: newId(), title: String(title || first.title || '모음 쇼츠').slice(0, 40), clips: ids, transition: 'flash',
      show_title: true, progress: true, render: null, createdAt: Date.now()}
    ;(p.combos ||= []).unshift(k)
    this.save(p)
    return k
  }

  updateCombo(id, kid, body = {}) {
    const p = this.get(id)
    const k = this.combo(p, kid)
    if (typeof body.title === 'string') k.title = body.title.slice(0, 40)
    if (Array.isArray(body.clips)) k.clips = body.clips.filter(cid => p.clips.some(c => c.id === cid))
    if (['cut', 'flash', 'fade', 'whoosh'].includes(body.transition)) k.transition = body.transition
    if (typeof body.show_title === 'boolean') k.show_title = body.show_title
    if (typeof body.progress === 'boolean') k.progress = body.progress
    this.save(p)
    return k
  }

  removeCombo(id, kid) {
    const p = this.get(id)
    const k = this.combo(p, kid)
    if (k.render?.file) fs.rmSync(this.folder(id, 'out', k.render.file), {force: true})
    p.combos = p.combos.filter(x => x !== k)
    this.save(p)
  }

  renderCombo(id, kid) {
    const p = this.get(id)
    const k = this.combo(p, kid)
    if (k.render?.status === 'working' || k.render?.status === 'queued') throw Object.assign(Error('이미 만드는 중이에요.'), {status: 409})
    if (k.clips.length < 2) throw Object.assign(Error('클립을 2개 이상 넣어 주세요.'), {status: 400})
    const prev = k.render?.file
    k.render = {status: 'queued', progress: 0}
    this.save(p)
    this.renderQueue = this.renderQueue.then(() => this.runCombo(p, k, prev).catch(e => {
      k.render = {status: 'error', error: e.message}
      this.save(p)
    }))
    return k
  }

  async runCombo(p, k, prev) {
    const clips = k.clips.map(cid => p.clips.find(c => c.id === cid)).filter(Boolean)
    if (clips.length < 2) throw Error('모음에 넣은 클립이 2개보다 적어요(지워진 클립이 있어요).')
    const st = k.render = {status: 'working', progress: 0, step: '준비 중'}
    this.save(p)
    const outDir = this.folder(p.id, 'out')
    const work = this.folder(p.id, 'work', newId())
    fs.mkdirSync(outDir, {recursive: true})
    fs.mkdirSync(work, {recursive: true})
    let lastSave = 0
    const tick = () => { if (Date.now() - lastSave > 700) { lastSave = Date.now(); this.save(p) } }
    try {
      // 1) 조각마다 클립 자기 편집대로 만든다 (모음 전체의 85%)
      const pieces = []
      for (const [i, c] of clips.entries()) {
        st.prefix = ` (${i + 1}/${clips.length})`
        await this.prepareClip(p, c, st)
        const dir = path.join(work, 'p' + i)
        fs.mkdirSync(dir, {recursive: true})
        const out = path.join(work, `piece_${i}.mp4`)
        await this.clipSpec(p, c, dir, out, {first: i === 0, last: i === clips.length - 1, title: k.show_title === false ? null : k.title})
        st.step = `조각 ${i + 1}/${clips.length} 만드는 중`
        this.save(p)
        await runMedia(['render', '--spec', path.join(dir, 'spec.json')], {onProgress: x => { st.progress = 0.85 * (i + x) / clips.length; tick() }})
        pieces.push(out)
      }
      // 2) 이어 붙이며 모음 제목·진행 바를 한 번만 얹는다
      st.step = '하나로 이어 붙이는 중'
      this.save(p)
      const first = clips[0]
      const ass = path.join(work, 'combo.ass')
      const name = `combo_${k.id}_${Date.now().toString(36)}.mp4`
      const spec = {inputs: pieces, out: path.join(outDir, name), transition: k.transition || 'flash', sfxdir, fontsdir, ass}
      // 모음 전체 길이를 재서 그 길이에 맞는 제목·진행 바 자막을 만든다
      const probe = await runMedia(['probe', '--in', ...pieces])
      fs.writeFileSync(ass, buildAss({...first, start: 0, end: probe.seconds, title: k.show_title === false ? '' : k.title, show_title: k.show_title !== false,
        segments: [], subtitles: false, band: {...(first.band || {}), text: ''},
        edit: {on: true, opts: {...Object.fromEntries(Object.keys(EDIT_OPTS).map(x => [x, false])), progress: k.progress !== false}, bar_color: first.edit?.bar_color}},
        undefined, {font: fontName()}))
      fs.writeFileSync(path.join(work, 'combo.json'), JSON.stringify(spec))
      const r = await runMedia(['concat', '--spec', path.join(work, 'combo.json')], {onProgress: x => { st.progress = 0.85 + 0.15 * x; tick() }})
      k.render = {status: 'done', progress: 1, file: name, seconds: r.seconds, encoder: r.encoder, starts: r.starts, at: Date.now()}
      if (prev && prev !== name) fs.rmSync(path.join(outDir, prev), {force: true})
      this.save(p)
    } finally { fs.rmSync(work, {recursive: true, force: true}) }
  }
}
