// (꾀꼬리 astra.mjs에서 가져옴 — 쇼츠 엔진을 따로 배포할 수 있게)
// Codex 앱 서버(ChatGPT 구독 로그인)로 gpt-6.3-astra를 부른다. API 키는 쓰지 않는다.
// 구독 포함량 안에서만 동작하도록, 유료 크레딧 사용 가능성이 보이면 멈춘다.
// 로그인은 꾀꼬리 전용 저장소(.codex-home)에만 저장된다: 이 PC의 다른 Codex 로그인(개발자 계정 등)은 쓰지 않고,
// 스트리머가 꾀꼬리 제어 화면에서 직접 로그인한 본인의 ChatGPT 계정만 쓴다.
import {spawn} from 'node:child_process'
import {createInterface} from 'node:readline'
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import {fileURLToPath} from 'node:url'

export const MODEL = 'gpt-6.3-astra'
const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..')
// 로그인 저장소: 쇼츠 전용 폴더. 꾀꼬리 폴더 안에 함께 설치되어 있고 꾀꼬리에 이미 로그인했으면 그 로그인을 같이 쓴다.
const OWN_HOME = path.join(ROOT, '.codex-home')
const ORIOLE_HOME = path.join(ROOT, '..', '.codex-home')
export const CODEX_HOME = process.env.SHORTS_CODEX_HOME ||
  (!fs.existsSync(path.join(OWN_HOME, 'auth.json')) && fs.existsSync(path.join(ORIOLE_HOME, 'auth.json')) ? ORIOLE_HOME : OWN_HOME)

function executable() {
  // 1) 꾀꼬리와 함께 설치된 Codex (npm @openai/codex) — VS Code 없이도 동작
  for (const base of [ROOT, path.join(ROOT, '..')]) {
    const bundled = path.join(base, 'node_modules', '@openai', 'codex-win32-x64', 'vendor', 'x86_64-pc-windows-msvc', 'bin', 'codex.exe')
    if (fs.existsSync(bundled)) return bundled
  }
  // 2) 없으면 VS Code ChatGPT 확장의 Codex (로그인 저장소는 그래도 꾀꼬리 전용을 쓴다)
  const base = path.join(os.homedir(), '.vscode', 'extensions')
  if (fs.existsSync(base)) for (const d of fs.readdirSync(base).filter(n => /^openai\.chatgpt-.*win32-x64$/.test(n)).sort((a, b) => b.localeCompare(a, undefined, {numeric: true}))) {
    const p = path.join(base, d, 'bin', 'windows-x86_64', 'codex.exe')
    if (fs.existsSync(p)) return p
  }
  return 'codex'
}

export function allowed(account, limits, model) {
  if (account?.type !== 'chatgpt') throw Error('ChatGPT 구독 로그인이 필요해요. API 키는 사용하지 않아요.')
  if (model?.model !== MODEL || !['image', 'audio'].every(m => model.inputModalities?.includes(m))) throw Error('Astra 6.3 음성·이미지 입력을 확인할 수 없어요.')
  const r = limits?.rateLimits
  if (!r || limits.ordinaryUsageAllowed !== true || r.spendControlReached || r.rateLimitReachedType ||
     r.credits?.hasCredits || r.credits?.unlimited || !['plus', 'pro', 'go', 'free', 'prolite', 'proLite'].includes(r.planType) ||
     [r.primary, r.secondary].some(w => w?.usedPercent >= 98)) throw Error('구독 포함량만 쓰는지 확인할 수 없어요. 유료 사용을 막기 위해 멈췄어요.')
}

// 구독 사용량 요약 (제어 화면 표시용). windows: 5시간·주간 등 한도별 사용 %와 초기화 시각
export function usageSummary(limits) {
  const r = limits?.rateLimits
  if (!r) return null
  const win = w => w && {used: w.usedPercent, mins: w.windowDurationMins ?? null, resetsAt: w.resetsAt ? w.resetsAt * 1000 : null}
  return {
    plan: r.planType || '', included: limits.ordinaryUsageAllowed ?? null,
    windows: [win(r.primary), win(r.secondary)].filter(Boolean),
    reached: !!(r.rateLimitReachedType || r.spendControlReached), credits: !!(r.credits?.hasCredits || r.credits?.unlimited),
    at: Date.now(),
  }
}

export function mediaInput(text, images = [], audio) {
  const input = [{type: 'text', text}]
  for (const p of images) input.push({type: 'localImage', path: p})
  if (audio) input.push({type: 'localAudio', path: audio})
  return input
}

export function objectSchema(props) {
  return {type: 'object', properties: props, required: Object.keys(props), additionalProperties: false}
}

const NO_TOOLS = {web_search: 'disabled', mcp_servers: {}, features: {shell_tool: false}}

// 도구를 전혀 쓰지 않는 요청(방송 분석·빠른 대답·시청자 답변)용 가벼운 설정.
// Codex가 매 요청에 자동으로 덧붙이는 권한·환경·앱·플러그인·스킬·메모리 등의 안내문과 도구 설명을 빼서
// 고정 입력을 약 10,200 → 6,300 토큰으로 줄인다 (실측). 이 요청들은 도구를 쓰지 않으므로 동작은 같다.
export const SLIM = {
  ...NO_TOOLS,
  include_permissions_instructions: false, include_environment_context: false, include_apps_instructions: false,
  include_collaboration_mode_instructions: false, include_skills_usage_instructions: false,
  include_plugin_usage_instructions: false, include_apps_usage_instructions: false,
  features: {shell_tool: false, apps: false, plugins: false, skills: false, memories: false, multi_agent: false, image_generation: false, unified_exec: false, apply_patch_freeform: false},
  tools: {view_image: false},
}

// 용도별 스레드 설정 (ai.mjs가 채운다)
export const PROFILES = {}

const APPROVALS = new Set(['item/commandExecution/requestApproval', 'item/fileChange/requestApproval'])

export class Astra {
  constructor({onApproval, onActivity, onUsage, onTool} = {}) {
    this.onUsage = onUsage
    this.onTool = onTool  // 프로그램이 제공하는 도구(브라우저 조작 등) 호출 처리: ({tool, arguments}) => 결과 글
    this.calls = {}   // 이번 실행에서 Astra에 보낸 요청 수 (용도별)
    this.pending = new Map()
    this.running = new Map()
    this.seq = 0
    this.threads = {}
    this.onApproval = onApproval
    this.onActivity = onActivity
  }

  send(obj) { this.child.stdin.write(JSON.stringify(obj) + '\n') }

  call(method, params = {}) {
    return new Promise((resolve, reject) => {
      const id = ++this.seq
      const t = setTimeout(() => { this.pending.delete(id); reject(Error(method + ' 응답 시간 초과')) }, 20000)
      this.pending.set(id, (err, val) => { clearTimeout(t); err ? reject(err) : resolve(val) })
      this.send({id, method, params})
    })
  }

  // Astra가 프로그램 쪽 도구를 부름 (profile.dynamicTools로 등록한 것)
  async answerTool(m) {
    let result
    try {
      if (!this.onTool) throw Error('이 도구를 쓸 수 없어요')
      const text = await this.onTool(m.params)
      result = {success: true, contentItems: [{type: 'inputText', text: String(text ?? '')}]}
    } catch (e) {
      result = {success: false, contentItems: [{type: 'inputText', text: '실패: ' + (e?.message || e)}]}
    }
    if (!this.closed) this.send({id: m.id, result})
  }

  async answerRequest(m) {
    if (m.method === 'item/tool/call') return this.answerTool(m)
    if (!APPROVALS.has(m.method) || !this.onApproval) {
      this.send({id: m.id, error: {code: -32601, message: '이 클라이언트는 해당 요청을 지원하지 않아요'}})
      return
    }
    let decision = 'decline'
    try { decision = await this.onApproval({method: m.method, ...m.params}) } catch {}
    this.send({id: m.id, result: {decision}})
  }

  receive(m) {
    if (m.id != null) {
      if (m.method) { this.answerRequest(m); return }
      this.pending.get(m.id)?.(m.error ? Error('Codex 오류 ' + m.error.code + ' ' + String(m.error.message).split('\n')[0].slice(0, 160)) : null, m.result)
      this.pending.delete(m.id)
      return
    }
    const p = m.params || {}
    if (m.method === 'account/login/completed') { this.loginDone?.(p); return }
    if (m.method === 'account/rateLimits/updated') { this.setLimits({...this.limits, rateLimits: p.rateLimits}); return }
    const job = this.running.get(p.threadId)
    if (!job) return
    if (m.method === 'item/agentMessage/delta' && job.onDelta) { job.stream += p.delta || ''; try { job.onDelta(job.stream) } catch {} }
    if (m.method === 'item/completed' && p.item?.type === 'agentMessage') job.text = p.item.text
    if (m.method === 'item/started' && job.profile.agent) this.onActivity?.(p.item)
    if (m.method === 'turn/completed') job.done(p.turn?.status === 'completed' ? null : Error('Astra 처리 실패 (' + (p.turn?.status || '알 수 없음') + ')'))
  }

  // Codex 앱 서버만 띄운다 (로그인 여부와 상관없이)
  async open() {
    fs.mkdirSync(CODEX_HOME, {recursive: true})
    // 로그인 정보를 Windows 자격 증명 저장소가 아닌 꾀꼬리 전용 폴더 파일에 저장 → 다른 Codex 로그인과 절대 섞이지 않음
    const args = ['app-server', '--stdio', '-c', 'mcp_servers={}', '-c', 'cli_auth_credentials_store="file"']
    const env = {...process.env, CODEX_HOME}
    for (const key of ['OPENAI_API_KEY', 'CODEX_API_KEY', 'OPENAI_BASE_URL']) delete env[key]
    const c = this.child = spawn(executable(), args, {windowsHide: true, env, stdio: ['pipe', 'pipe', 'ignore']})
    c.on('error', () => this.close()); c.on('exit', () => this.close()); c.stdin.on('error', () => this.close())
    createInterface({input: c.stdout}).on('line', l => { let m; try { m = JSON.parse(l) } catch { return } this.receive(m) })
    await this.call('initialize', {clientInfo: {name: 'oriole-shorts', title: 'Oriole Shorts', version: '0.1.0'}, capabilities: {experimentalApi: true}})
    this.send({method: 'initialized'})
  }

  // 로그인된 ChatGPT 계정 (없으면 null)
  setLimits(l) {
    if (!l) return
    this.limits = l
    this.onUsage?.(this.usage())
  }

  usage() { const u = usageSummary(this.limits); return u && {...u, calls: {...this.calls}} }

  // 지금 사용량을 새로 읽어 온다
  async readUsage() {
    this.setLimits(await this.call('account/rateLimits/read'))
    this.checkedAt = Date.now()
    return this.usage()
  }

  async whoami() {
    const a = await this.call('account/read', {refreshToken: false})
    return a.account?.type === 'chatgpt' ? {email: a.account.email || '', plan: a.account.planType || ''} : null
  }

  // 스트리머 본인 ChatGPT 계정 로그인: 기본 브라우저로 로그인 페이지를 열고 완료를 기다린다
  async login(openUrl, timeoutMs = 10 * 60000) {
    const done = new Promise((resolve, reject) => {
      const t = setTimeout(() => reject(Error('로그인 시간(10분)이 지났어요')), timeoutMs)
      this.loginDone = p => { clearTimeout(t); p.success ? resolve() : reject(Error(p.error || '로그인 실패')) }
    })
    const r = await this.call('account/login/start', {type: 'chatgpt'})
    this.loginId = r.loginId
    openUrl(r.authUrl)
    await done
    this.loginId = null
    return this.whoami()
  }

  async cancelLogin() { if (this.loginId) try { await this.call('account/login/cancel', {loginId: this.loginId}) } catch {} }

  async logout() { await this.call('account/logout') }

  async connect() {
    await this.open()
    const [a, m, l] = await Promise.all([this.call('account/read', {refreshToken: false}), this.call('model/list', {limit: 100}), this.call('account/rateLimits/read').catch(() => null)])
    if (a.account?.type !== 'chatgpt') throw Error('ChatGPT 계정이 로그인되어 있지 않아요. 제어 화면에서 "ChatGPT 계정 로그인"을 눌러 주세요.')
    this.account = a.account
    this.model = m.data.find(x => x.model === MODEL)
    this.info = {auth: a.account?.type, email: a.account?.email, model: this.model?.model, input: this.model?.inputModalities, included: l?.ordinaryUsageAllowed, plan: l?.rateLimits?.planType, credits: l?.rateLimits?.credits?.hasCredits, used: l?.rateLimits?.primary?.usedPercent}
    this.setLimits(l)
    if (l) this.checkedAt = Date.now()
    allowed(this.account, l, this.model)
    return this.info
  }

  busy(kind) { const t = this.threads[kind]; return !!(t?.id && this.running.has(t.id)) }

  forget(kind) { delete this.threads[kind] }

  // 대화 스레드를 미리 열어 둔다 (첫 요청 때 스레드 만드는 시간을 아끼기 위해)
  async prepare(kind, instructions, {cwd, overrides = {}} = {}) {
    const profile = {...PROFILES[kind], ...overrides}
    if (this.closed) throw Error('Codex 연결이 종료됐어요.')
    let th = this.threads[kind]
    if (th && th.count < profile.maxTurns && th.instructions === instructions) return th
    if (th?.opening && th.instructions === instructions) return th.opening
    const params = {model: MODEL, ephemeral: true, approvalPolicy: profile.approvalPolicy, sandbox: profile.sandbox, allowProviderModelFallback: false, config: profile.config}
    if (profile.environments) params.environments = profile.environments
    if (profile.dynamicTools) params.dynamicTools = profile.dynamicTools
    if (cwd) params.cwd = cwd
    if (profile.agent) params.developerInstructions = instructions
    else params.baseInstructions = instructions
    const opening = this.call('thread/start', params).then(({thread}) => {
      const t = {id: thread.id, count: 0, instructions}
      if (this.threads[kind]?.opening === opening) this.threads[kind] = t
      return t
    }, e => { if (this.threads[kind]?.opening === opening) delete this.threads[kind]; throw e })
    this.threads[kind] = {opening, instructions}
    return opening
  }

  // kind: watch | talk | viewer | research | pc. instructions: 해당 용도의 지시문. schema가 있으면 JSON으로 돌려준다.
  // 구독 포함량 확인. 2분 안에 확인한 결과가 있으면 그걸로 판단하고(사용량 변경 알림도 반영됨), 20초가 지났으면 뒤에서 새로 읽는다.
  async checkUsage() {
    const age = this.checkedAt ? Date.now() - this.checkedAt : Infinity
    if (age > 120000) {
      this.setLimits(await this.call('account/rateLimits/read'))
      this.checkedAt = Date.now()
    } else if (age > 20000 && !this.checking) {
      this.checking = this.call('account/rateLimits/read').then(l => { this.setLimits(l); this.checkedAt = Date.now() }, () => {}).finally(() => { this.checking = null })
    }
    allowed(this.account, this.limits, this.model)
  }

  // 진행 중인 요청 멈추기 (동시 요청 중 늦은 쪽 정리용)
  // 요청을 부른 쪽에는 바로 취소로 알리고, 스레드는 버리지 않는다(이어 쓰며 재사용하기 위해).
  // Codex 쪽에서 멈춤이 끝날 때(turn/completed)까지는 그 스레드에 새 요청을 넣지 않는다.
  cancel(job) {
    if (!job || job.cancelled || this.running.get(job.id) !== job) return
    job.cancelled = true
    if (job.turnId) this.call('turn/interrupt', {threadId: job.id, turnId: job.turnId}).catch(() => {})
    job.settle(Error('취소됨'))
  }

  // onDelta(지금까지 받은 글): 대답이 오는 대로 받기. control.job: 취소용
  async ask(kind, {instructions, text, images, audio, schema, cwd, overrides = {}, onDelta, control}) {
    const profile = {...PROFILES[kind], ...overrides}
    let [th] = await Promise.all([this.prepare(kind, instructions, {cwd, overrides}), this.checkUsage()])
    if (this.running.has(th.id) && profile.prewarm) {
      // 직전에 멈춘 요청이 아직 정리 중이면 기다리지 않고 새 스레드로 (응답 시간 우선)
      this.forget(kind)
      th = await this.prepare(kind, instructions, {cwd, overrides})
    }
    const id = th.id
    if (this.running.has(id)) throw Error('이전 요청을 처리하는 중이에요')
    th.count++
    this.calls[kind] = (this.calls[kind] || 0) + 1
    // 다음 요청을 위해 새 스레드를 미리 열어 둔다
    if (profile.prewarm && th.count >= profile.maxTurns) this.prepare(kind, instructions, {cwd, overrides}).catch(() => {})
    const params = {threadId: id, model: MODEL, input: mediaInput(text, images, audio)}
    if (schema) params.outputSchema = schema
    if (profile.effort && this.model.supportedReasoningEfforts?.some(x => x.reasoningEffort === profile.effort)) params.effort = profile.effort
    return new Promise((resolve, reject) => {
      let settled = false
      const job = {id, text: '', stream: '', onDelta, profile,
        // 부른 쪽에 결과 전달 (한 번만)
        settle: (e, value) => {
          if (settled) return
          settled = true
          if (e) reject(e); else resolve(value)
        },
        // 이 요청이 Codex 쪽에서 끝남
        done: e => {
          if (this.running.get(id) !== job) return
          clearTimeout(timer)
          this.running.delete(id)
          if (job.cancelled) return
          if (e) { if (this.threads[kind]?.id === id) delete this.threads[kind]; job.settle(e); return }
          if (!schema) return job.settle(null, job.text)
          try { job.settle(null, JSON.parse(job.text)) } catch { job.settle(Error('Astra 응답 형식 오류')) }
        }}
      const timer = setTimeout(() => job.done(Error('Astra 응답 시간 초과')), profile.timeout)
      this.running.set(id, job)
      if (control) control.job = job
      this.call('turn/start', params).then(r => {
        job.turnId = r?.turn?.id
        if (job.cancelled && job.turnId) this.call('turn/interrupt', {threadId: id, turnId: job.turnId}).catch(() => {}) // 시작 전에 취소된 경우
      }, job.done)
    })
  }

  close() {
    if (this.closed) return
    this.closed = true
    const e = Error('Codex 연결 종료')
    for (const cb of this.pending.values()) cb(e)
    this.pending.clear()
    for (const job of this.running.values()) job.done(e)
    this.child?.stdin.end()
    this.child?.kill()
  }
}

