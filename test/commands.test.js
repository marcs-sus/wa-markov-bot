import assert from 'node:assert/strict'
import test from 'node:test'
import {
  formatProbability,
  helpText,
  parseCommand,
  parseProbability,
} from '../src/commands.js'

test('parseCommand requires the prefix as a whole command token', () => {
  assert.deepEqual(parseCommand('!markov'), { name: 'help', args: [] })
  assert.deepEqual(parseCommand('  !markov probability 5.5  '), {
    name: 'probability',
    args: ['5.5'],
  })
  assert.deepEqual(parseCommand('!markov GROUPS add'), {
    name: 'groups',
    args: ['add'],
  })
  assert.equal(parseCommand('!markovx trigger'), null)
  assert.equal(parseCommand('hello !markov trigger'), null)
  assert.equal(parseCommand(''), null)
  assert.equal(parseCommand(undefined), null)
})

test('parseProbability enforces range and two decimal places', () => {
  assert.deepEqual(parseProbability(['0']), { ok: true, value: 0 })
  assert.deepEqual(parseProbability(['5']), { ok: true, value: 5 })
  assert.deepEqual(parseProbability(['5.25']), { ok: true, value: 5.25 })
  assert.deepEqual(parseProbability(['100']), { ok: true, value: 100 })

  for (const args of [
    [],
    ['5', '6'],
    ['5.255'],
    ['-1'],
    ['100.01'],
    ['abc'],
    ['5%'],
  ]) {
    assert.equal(parseProbability(args).ok, false, JSON.stringify(args))
  }
})

test('formatProbability drops trailing decimal zeroes', () => {
  assert.equal(formatProbability(0), '0%')
  assert.equal(formatProbability(5), '5%')
  assert.equal(formatProbability(5.5), '5.5%')
  assert.equal(formatProbability(12.34), '12.34%')
})

test('help lists the supported commands and omits groups list', () => {
  const text = helpText()
  assert.match(text, /!markov groups add/)
  assert.match(text, /!markov groups remove/)
  assert.match(text, /!markov trigger/)
  assert.match(text, /!markov probability <0-100>/)
  assert.match(text, /!markov stats/)
  assert.match(text, /!markov reset confirm/)
  assert.match(text, /group admin/)
  assert.doesNotMatch(text, /groups list/)
})
