import path from 'node:path'

export const COMMAND_PREFIX = '!markov'
export const DEFAULT_PROBABILITY = 5
export const DEFAULT_MAX_MESSAGES_PER_GROUP = 2000
export const MAX_GENERATED_WORDS = 40
export const GROUP_JID_SUFFIX = '@g.us'

const MAX_PRUNE_BATCH = 100

export function isGroupJid(value) {
  return typeof value === 'string' && value.endsWith(GROUP_JID_SUFFIX)
}

function parsePositiveInteger(raw, fallback, name) {
  if (raw === undefined || raw === null) return fallback
  const text = String(raw).trim()
  if (text === '') return fallback
  const value = Number(text)
  if (!Number.isInteger(value) || value < 1) {
    throw new Error(`${name} must be a positive integer`)
  }
  return value
}

export function loadConfig(env = process.env, cwd = process.cwd()) {
  const dataDir = path.resolve(cwd, env.DATA_DIR?.trim() || 'data')
  const maxMessagesPerGroup = parsePositiveInteger(
    env.MAX_MESSAGES_PER_GROUP,
    DEFAULT_MAX_MESSAGES_PER_GROUP,
    'MAX_MESSAGES_PER_GROUP'
  )

  return {
    dataDir,
    authDir: path.resolve(cwd, env.AUTH_DIR?.trim() || '.wwebjs_auth'),
    webCacheDir: path.join(dataDir, 'wwebjs_cache'),
    executablePath: env.PUPPETEER_EXECUTABLE_PATH?.trim() || undefined,
    maxMessagesPerGroup,
    pruneBatchSize: Math.min(
      maxMessagesPerGroup,
      Math.max(
        1,
        Math.min(MAX_PRUNE_BATCH, Math.ceil(maxMessagesPerGroup / 10))
      )
    ),
    commandPrefix: COMMAND_PREFIX,
    defaultProbability: DEFAULT_PROBABILITY,
    maxGeneratedWords: MAX_GENERATED_WORDS,
  }
}
