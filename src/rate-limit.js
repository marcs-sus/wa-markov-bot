export class RateLimiter {
  constructor({ maxMessages, windowMs, now = Date.now }) {
    if (!Number.isInteger(maxMessages) || maxMessages < 1) {
      throw new Error('maxMessages must be a positive integer')
    }
    if (!Number.isInteger(windowMs) || windowMs < 1) {
      throw new Error('windowMs must be a positive integer')
    }
    if (typeof now !== 'function') {
      throw new TypeError('now must be a function')
    }

    this.maxMessages = maxMessages
    this.windowMs = windowMs
    this.now = now
    this.timestamps = new Map()
  }

  consume(key) {
    const now = this.now()
    const cutoff = now - this.windowMs
    const timestamps = this.timestamps.get(key) ?? []

    while (timestamps.length > 0 && timestamps[0] <= cutoff) {
      timestamps.shift()
    }

    if (timestamps.length >= this.maxMessages) {
      this.timestamps.set(key, timestamps)
      return {
        allowed: false,
        retryAfterMs: Math.max(1, timestamps[0] + this.windowMs - now),
      }
    }

    timestamps.push(now)
    this.timestamps.set(key, timestamps)
    return { allowed: true, retryAfterMs: 0 }
  }

  reset(key) {
    this.timestamps.delete(key)
  }

  clear() {
    this.timestamps.clear()
  }
}
