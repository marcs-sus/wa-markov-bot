import { MAX_GENERATED_WORDS } from './config.js'

const BOS = 0
const EOS = 1

export function tokenize(text) {
  return String(text ?? '')
    .trim()
    .split(/\s+/)
    .filter(Boolean)
}

export class MarkovChain {
  constructor({ maxWords = MAX_GENERATED_WORDS } = {}) {
    if (!Number.isInteger(maxWords) || maxWords < 1) {
      throw new Error('maxWords must be a positive integer')
    }
    this.maxWords = maxWords
    this.messageCount = 0
    this.tokenToId = new Map()
    this.idToToken = [null, null]
    this.transitions = new Map()
  }

  get vocabularySize() {
    return this.tokenToId.size
  }

  addMessage(text) {
    const tokens = tokenize(text)
    if (tokens.length === 0) return false

    let prev2 = BOS
    let prev1 = BOS
    for (const token of tokens) {
      const id = this.#intern(token)
      this.#addEdge(prev2, prev1, id)
      prev2 = prev1
      prev1 = id
    }
    this.#addEdge(prev2, prev1, EOS)
    this.messageCount += 1
    return true
  }

  generate(random = Math.random) {
    if (this.messageCount === 0) return null

    const words = []
    let prev2 = BOS
    let prev1 = BOS
    while (words.length < this.maxWords) {
      const token = this.#sampleNext(prev2, prev1, random)
      if (token === null || token === EOS) break
      words.push(this.idToToken[token])
      prev2 = prev1
      prev1 = token
    }

    return words.length === 0 ? null : words.join(' ')
  }

  stats() {
    let transitions = 0
    for (const state of this.transitions.values()) {
      transitions += state.counts.size
    }
    return {
      messages: this.messageCount,
      vocabulary: this.tokenToId.size,
      states: this.transitions.size,
      transitions,
    }
  }

  #intern(token) {
    let id = this.tokenToId.get(token)
    if (id === undefined) {
      id = this.idToToken.length
      this.tokenToId.set(token, id)
      this.idToToken.push(token)
    }
    return id
  }

  #stateKey(prev2, prev1) {
    return `${prev2}:${prev1}`
  }

  #addEdge(prev2, prev1, next) {
    const key = this.#stateKey(prev2, prev1)
    let state = this.transitions.get(key)
    if (!state) {
      state = { counts: new Map(), total: 0 }
      this.transitions.set(key, state)
    }
    state.counts.set(next, (state.counts.get(next) ?? 0) + 1)
    state.total += 1
  }

  #sampleNext(prev2, prev1, random) {
    const state = this.transitions.get(this.#stateKey(prev2, prev1))
    if (!state) return null

    let roll = random() * state.total
    for (const [token, count] of state.counts) {
      roll -= count
      if (roll < 0) return token
    }

    let last = null
    for (const token of state.counts.keys()) last = token
    return last
  }
}
