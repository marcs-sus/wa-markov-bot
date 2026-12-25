import assert from 'node:assert/strict'
import test from 'node:test'
import { MarkovChain, tokenize } from '../src/markov.js'

function sequenceRandom(values, fallback = 0) {
  let index = 0
  return () => values[index++] ?? fallback
}

test('tokenize preserves word tokens and drops surrounding whitespace', () => {
  assert.deepEqual(tokenize('  Olá,   mundo!\nTudo  bem? '), [
    'Olá,',
    'mundo!',
    'Tudo',
    'bem?',
  ])
  assert.deepEqual(tokenize('   '), [])
  assert.deepEqual(tokenize(undefined), [])
})

test('empty chain cannot generate and ignores blank messages', () => {
  const chain = new MarkovChain()
  assert.equal(chain.addMessage('   '), false)
  assert.equal(
    chain.generate(() => 0),
    null
  )
  assert.deepEqual(chain.stats(), {
    messages: 0,
    vocabulary: 0,
    states: 0,
    transitions: 0,
  })
})

test('a single learned message is reproduced exactly', () => {
  const chain = new MarkovChain()
  assert.equal(chain.addMessage('Olá,  mundo!'), true)
  assert.equal(
    chain.generate(() => 0),
    'Olá, mundo!'
  )
  assert.equal(
    chain.generate(() => 0.999),
    'Olá, mundo!'
  )
  assert.deepEqual(chain.stats(), {
    messages: 1,
    vocabulary: 2,
    states: 3,
    transitions: 3,
  })
})

test('generation follows observed transitions and stays inside messages', () => {
  const chain = new MarkovChain()
  chain.addMessage('a b')
  chain.addMessage('a c')
  chain.addMessage('b d')

  assert.equal(chain.generate(sequenceRandom([0.1, 0.9, 0])), 'a c')
  assert.equal(chain.generate(sequenceRandom([0.9, 0, 0])), 'b d')
  assert.equal(
    chain.generate(sequenceRandom([0.9, 0, 0])).includes('c d'),
    false
  )
})

test('generation stops at the configured word limit', () => {
  const chain = new MarkovChain({ maxWords: 5 })
  chain.addMessage('a b')
  chain.addMessage('b a')
  chain.addMessage('a b a')
  chain.addMessage('a b a b')

  assert.equal(
    chain.generate(sequenceRandom([0.6, 0.6, 0.6, 0.9, 0.6])),
    'a b a b a'
  )
})

test('model rejects an invalid word limit', () => {
  assert.throws(() => new MarkovChain({ maxWords: 0 }), /positive integer/)
  assert.throws(() => new MarkovChain({ maxWords: 1.5 }), /positive integer/)
})
