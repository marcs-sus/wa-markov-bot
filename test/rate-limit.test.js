import assert from 'node:assert/strict'
import test from 'node:test'
import { RateLimiter } from '../src/rate-limit.js'

test('enforces a sliding window per key', () => {
  let now = 0
  const limiter = new RateLimiter({
    maxMessages: 2,
    windowMs: 1000,
    now: () => now,
  })

  assert.deepEqual(limiter.consume('g1'), { allowed: true, retryAfterMs: 0 })

  now = 500
  assert.deepEqual(limiter.consume('g1'), { allowed: true, retryAfterMs: 0 })

  now = 999
  assert.deepEqual(limiter.consume('g1'), { allowed: false, retryAfterMs: 1 })

  now = 1000
  assert.deepEqual(limiter.consume('g1'), { allowed: true, retryAfterMs: 0 })

  now = 1001
  assert.deepEqual(limiter.consume('g1'), { allowed: false, retryAfterMs: 499 })

  assert.deepEqual(limiter.consume('g2'), { allowed: true, retryAfterMs: 0 })
})

test('reset and clear forget recorded messages', () => {
  const limiter = new RateLimiter({ maxMessages: 1, windowMs: 1000 })
  assert.equal(limiter.consume('g1').allowed, true)
  assert.equal(limiter.consume('g1').allowed, false)

  limiter.reset('g1')
  assert.equal(limiter.consume('g1').allowed, true)

  limiter.clear()
  assert.equal(limiter.consume('g1').allowed, true)
})

test('validates constructor options', () => {
  assert.throws(
    () => new RateLimiter({ maxMessages: 0, windowMs: 1000 }),
    /maxMessages/
  )
  assert.throws(
    () => new RateLimiter({ maxMessages: 1, windowMs: 0 }),
    /windowMs/
  )
  assert.throws(
    () => new RateLimiter({ maxMessages: 1, windowMs: 1000, now: 'bad' }),
    /now/
  )
})
