import assert from 'node:assert/strict'
import test from 'node:test'
import {
  DEFAULT_RATE_LIMIT_MAX_MESSAGES,
  DEFAULT_RATE_LIMIT_WINDOW_SECONDS,
  loadConfig,
} from '../src/config.js'

test('rate limit defaults and environment overrides', () => {
  const defaults = loadConfig({})
  assert.equal(defaults.rateLimitMaxMessages, DEFAULT_RATE_LIMIT_MAX_MESSAGES)
  assert.equal(
    defaults.rateLimitWindowMs,
    DEFAULT_RATE_LIMIT_WINDOW_SECONDS * 1000
  )

  const custom = loadConfig({
    RATE_LIMIT_MAX_MESSAGES: '7',
    RATE_LIMIT_WINDOW_SECONDS: '30',
  })
  assert.equal(custom.rateLimitMaxMessages, 7)
  assert.equal(custom.rateLimitWindowMs, 30000)

  assert.throws(
    () => loadConfig({ RATE_LIMIT_MAX_MESSAGES: '0' }),
    /RATE_LIMIT_MAX_MESSAGES/
  )
  assert.throws(
    () => loadConfig({ RATE_LIMIT_WINDOW_SECONDS: 'abc' }),
    /RATE_LIMIT_WINDOW_SECONDS/
  )
})
