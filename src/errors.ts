// Ошибки и коды выхода. Коды — часть интерфейса (описаны в README): на них опираются скрипты и CI.

export const EXIT = { ok: 0, fail: 1, usage: 2, auth: 3 } as const

export interface ErrorField {
  field: string
  message: string
}

export interface ErrorInfo {
  type: string
  code?: number
  fields?: ErrorField[]
  details?: unknown
  error_id?: string
  hint?: string
}

/** Ошибка, которую видит пользователь: текст, стабильный type и код выхода. */
export class CliError extends Error {
  constructor(
    message: string,
    readonly exit: number,
    readonly info: ErrorInfo,
  ) {
    super(message)
  }
}

/** Неверные аргументы или файл: до API дело не дошло. */
export class UsageError extends CliError {
  constructor(message: string, hint?: string) {
    super(message, EXIT.usage, { type: 'usage', ...(hint ? { hint } : {}) })
  }
}

/** Ключа нет или он не того вида. */
export class KeyError extends CliError {
  constructor(message: string, type = 'no_api_key') {
    super(message, EXIT.auth, { type })
  }
}

/** Запрос не дошёл или ответ не пришёл. unknown — изменение могло выполниться. */
export class NetworkError extends CliError {
  constructor(
    message: string,
    readonly unknown = false,
  ) {
    super(message, EXIT.fail, { type: 'network_error' })
  }
}

/** API ответило ошибкой. */
export class ApiError extends CliError {
  constructor(
    readonly status: number,
    message: string,
    info: ErrorInfo,
  ) {
    const auth = status === 401 || info.type === 'api_key_scope_missing' || info.type === 'project_forbidden'
    super(message, auth ? EXIT.auth : EXIT.fail, { ...info, code: status })
  }
}
