// media.py(PyAV) 실행 도우미. 진행률 줄('progress 0.42')을 받아 onProgress로 넘기고, 마지막 JSON 줄을 결과로 돌려준다.
import {spawn} from 'node:child_process'
import {createInterface} from 'node:readline'
import fs from 'node:fs'
import path from 'node:path'
import {fileURLToPath} from 'node:url'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const SCRIPT = path.join(HERE, 'media.py')

export function python() {
  const candidates = [
    process.env.SHORTS_PYTHON,
    path.join(HERE, '..', '.venv', 'Scripts', 'python.exe'),
    path.join(HERE, '..', '..', '.venv', 'Scripts', 'python.exe'), // 꾀꼬리와 함께 설치된 경우
    path.join(HERE, '..', '.venv', 'bin', 'python'),
  ].filter(Boolean)
  return candidates.find(p => fs.existsSync(p)) || 'python'
}

export function runMedia(args, {onProgress, signal} = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(python(), [SCRIPT, ...args], {windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'], env: {...process.env, PYTHONIOENCODING: 'utf-8'}})
    let last = null, err = ''
    const abort = () => { child.kill(); reject(Error('취소됨')) }
    signal?.addEventListener('abort', abort, {once: true})
    createInterface({input: child.stdout}).on('line', line => {
      if (line.startsWith('progress ')) { onProgress?.(Number(line.slice(9))); return }
      try { last = JSON.parse(line) } catch {}
    })
    child.stderr.on('data', d => { err = (err + d).slice(-2000) })
    child.on('error', reject)
    child.on('close', code => {
      signal?.removeEventListener('abort', abort)
      if (signal?.aborted) return
      if (last?.error) return reject(Error(last.error))
      if (code !== 0 || !last) return reject(Error('영상 처리 실패' + (err ? ': ' + err.trim().split('\n').at(-1) : '')))
      resolve(last)
    })
  })
}
