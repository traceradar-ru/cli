// Ключ и адрес API: переменные окружения важнее файла. Файл с ключом доступен только владельцу.

import { chmodSync, mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { isAbsolute, join, dirname } from 'node:path'
import { CliError, EXIT, KeyError, UsageError } from './errors.js'

export const DEFAULT_API_URL = 'https://api.traceradar.ru/api/external/v1'

export interface Env {
  [name: string]: string | undefined
}

export interface Place {
  env: Env
  home: string
  platform: string
}

export interface Credentials {
  key: string
  apiUrl: string
  source: 'env' | 'file'
}

export function configPath(p: Place): string {
  const abs = (v: string | undefined): string | undefined => (v && isAbsolute(v) ? v : undefined)
  const base =
    p.platform === 'win32'
      ? (abs(p.env['APPDATA']) ?? join(p.home, 'AppData', 'Roaming'))
      : (abs(p.env['XDG_CONFIG_HOME']) ?? join(p.home, '.config'))
  return join(base, 'traceradar', 'config.json')
}

const isLocal = (host: string): boolean => host === 'localhost' || host === '127.0.0.1' || host === '[::1]'

/** Адрес, на который можно слать секрет: https, а http — только на этой машине. */
export function isSafeUrl(u: URL): boolean {
  return (u.protocol === 'https:' || (u.protocol === 'http:' && isLocal(u.hostname))) && !u.username && !u.password
}

export function apiUrl(raw: string): string {
  const bad = (why: string): UsageError => new UsageError(`Неверный TRACERADAR_API_URL: ${why}`)
  if (!URL.canParse(raw)) throw bad('это не адрес')
  const u = new URL(raw)
  if (!isSafeUrl(u)) throw bad('нужен https:// без логина и пароля (http:// — только для localhost)')
  if (u.search || u.hash) throw bad('без параметров и #')
  return u.origin + u.pathname.replace(/\/+$/, '')
}

export function checkKey(raw: string): string {
  const key = raw.trim()
  if (!key) throw new KeyError('Ключ пустой')
  if (!/^traceradar_[A-Za-z0-9_-]{8,200}$/.test(key))
    throw new KeyError('Это не ключ API: ключ начинается с «traceradar_», без пробелов', 'api_key_invalid')
  return key
}

interface Saved {
  api_key: string
  api_url: string
}

export function readConfig(p: Place): Saved | undefined {
  const file = configPath(p)
  let text: string
  try {
    text = readFileSync(file, 'utf8')
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return undefined
    throw new CliError(`Не удалось прочитать ${file}`, EXIT.auth, { type: 'config_error' })
  }
  try {
    const c = JSON.parse(text) as Partial<Saved>
    if (typeof c.api_key === 'string') return { api_key: c.api_key, api_url: c.api_url ?? DEFAULT_API_URL }
  } catch {
    // ниже — общая ошибка
  }
  throw new CliError(`Файл ${file} повреждён — войдите заново: traceradar login`, EXIT.auth, { type: 'config_error' })
}

export function writeConfig(p: Place, c: Saved): string {
  const file = configPath(p)
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 })
  // Сначала — новый файл с правами 0600, потом замена: ключ ни на миг не лежит в файле с чужими правами
  const tmp = `${file}.${process.pid}.tmp`
  try {
    writeFileSync(tmp, JSON.stringify(c, null, 2) + '\n', { mode: 0o600, flag: 'wx' })
    chmodSync(tmp, 0o600)
    renameSync(tmp, file)
  } catch (e) {
    rmSync(tmp, { force: true })
    throw e
  }
  return file
}

export function removeConfig(p: Place): boolean {
  const file = configPath(p)
  try {
    rmSync(file)
    return true
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return false
    throw e
  }
}

export function credentials(p: Place, warn: (s: string) => void): Credentials {
  const envUrl = p.env['TRACERADAR_API_URL'] ? apiUrl(p.env['TRACERADAR_API_URL']) : undefined
  if (p.env['TRACERADAR_API_KEY'])
    return { key: checkKey(p.env['TRACERADAR_API_KEY']), apiUrl: envUrl ?? DEFAULT_API_URL, source: 'env' }

  const saved = readConfig(p)
  if (!saved) throw new KeyError('Нет ключа API: выполните traceradar login или задайте переменную TRACERADAR_API_KEY')
  const savedUrl = apiUrl(saved.api_url)
  // Сохранённый ключ уходит только на тот адрес, для которого его вводили
  if (envUrl && envUrl !== savedUrl)
    throw new KeyError(`Ключ сохранён для ${savedUrl}, а TRACERADAR_API_URL — ${envUrl}: войдите заново (traceradar login)`)
  if (p.platform !== 'win32') {
    const file = configPath(p)
    if (statSync(file).mode & 0o077) warn(`Файл с ключом доступен другим пользователям — выполните: chmod 600 ${file}`)
  }
  return { key: checkKey(saved.api_key), apiUrl: savedUrl, source: 'file' }
}

/** Убрать ключи из любого служебного текста. */
export function mask(s: string, key?: string): string {
  const out = key ? s.replaceAll(key, 'traceradar_•••') : s
  return out.replace(/traceradar_[A-Za-z0-9_-]{8,}/g, 'traceradar_•••')
}
