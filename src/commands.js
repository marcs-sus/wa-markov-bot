import { COMMAND_PREFIX } from './config.js'

const PROBABILITY_PATTERN = /^\d+(?:\.\d{1,2})?$/

export function parseCommand(body, prefix = COMMAND_PREFIX) {
  if (typeof body !== 'string') return null

  const text = body.trim()
  if (!text.startsWith(prefix)) return null

  const remainder = text.slice(prefix.length)
  if (remainder.length > 0 && !/^\s/.test(remainder)) return null

  const parts = remainder.trim().split(/\s+/).filter(Boolean)
  if (parts.length === 0) return { name: 'help', args: [] }

  return {
    name: parts[0].toLowerCase(),
    args: parts.slice(1),
  }
}

export function parseProbability(args) {
  if (!Array.isArray(args) || args.length !== 1) {
    return {
      ok: false,
      error: `Usage: ${COMMAND_PREFIX} probability <0-100>`,
    }
  }

  const raw = args[0]
  if (!PROBABILITY_PATTERN.test(raw)) {
    return {
      ok: false,
      error:
        'Probability must be a number between 0 and 100 with at most 2 decimal places.',
    }
  }

  const value = Number(raw)
  if (!Number.isFinite(value) || value < 0 || value > 100) {
    return {
      ok: false,
      error: 'Probability must be between 0 and 100.',
    }
  }

  return { ok: true, value }
}

export function formatProbability(value) {
  return `${Number(value)}%`
}

export function helpText(prefix = COMMAND_PREFIX) {
  return [
    '*Available commands*',
    `*${prefix} help* - show this help`,
    `*${prefix} groups add* - enable this group`,
    `*${prefix} groups remove* - disable this group (history is kept)`,
    `*${prefix} trigger* - generate and send a message now`,
    `*${prefix} probability* - show the trigger probability`,
    `*${prefix} probability <0-100>* - set the trigger probability`,
    `*${prefix} stats* - show saved data and model statistics`,
    `*${prefix} reset confirm* - delete saved messages and learned context`,
    '',
    'Admin commands require a group admin.',
  ].join('\n')
}
