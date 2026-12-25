import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { Storage } from '../src/storage.js'

const GROUP_ONE = '120363000000000001@g.us'
const GROUP_TWO = '120363000000000002@g.us'

function createDataDir(t) {
  const dir = mkdtempSync(path.join(tmpdir(), 'wa-markov-storage-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

function openStorage(t, dataDir, overrides = {}) {
  const storage = new Storage({
    dataDir,
    maxMessagesPerGroup: 10,
    pruneBatchSize: 2,
    defaultProbability: 5,
    ...overrides,
  })
  storage.open()
  t.after(() => storage.close())
  return storage
}

function addMessages(storage, groupId, messages) {
  return messages.map((body, index) =>
    storage.appendMessage(groupId, {
      waId: `wa-${index + 1}`,
      body,
      ts: 1_700_000_000 + index,
    })
  )
}

test('groups can be added, disabled, resumed, and configured', (t) => {
  const storage = openStorage(t, createDataDir(t))

  assert.equal(storage.getGroup(GROUP_ONE), null)
  const added = storage.addGroup(GROUP_ONE)
  assert.equal(added.status, 'added')
  assert.equal(added.group.enabled, true)
  assert.equal(added.group.probability, 5)
  assert.match(added.group.fileKey, /^[a-f0-9]{64}$/)

  assert.equal(storage.addGroup(GROUP_ONE).status, 'already_enabled')
  assert.equal(storage.setProbability(GROUP_ONE, 12.34).probability, 12.34)

  const disabled = storage.disableGroup(GROUP_ONE)
  assert.equal(disabled.changed, true)
  assert.equal(disabled.group.enabled, false)
  assert.equal(storage.disableGroup(GROUP_ONE).changed, false)
  assert.equal(storage.disableGroup(GROUP_TWO), null)

  const resumed = storage.addGroup(GROUP_ONE)
  assert.equal(resumed.status, 'resumed')
  assert.equal(resumed.group.enabled, true)
  assert.equal(resumed.group.probability, 12.34)
  assert.equal(resumed.group.fileKey, added.group.fileKey)

  assert.throws(
    () => storage.addGroup('5511999999999@c.us'),
    /Invalid group id/
  )
  assert.throws(() => storage.setProbability(GROUP_ONE, 100.01), RangeError)
})

test('messages are isolated per group and duplicate message ids are ignored', (t) => {
  const dataDir = createDataDir(t)
  const storage = openStorage(t, dataDir)
  const first = storage.addGroup(GROUP_ONE).group
  const second = storage.addGroup(GROUP_TWO).group

  assert.notEqual(first.fileKey, second.fileKey)
  assert.notEqual(
    path.join(dataDir, 'groups', `${first.fileKey}.sqlite`),
    path.join(dataDir, 'groups', `${second.fileKey}.sqlite`)
  )

  assert.deepEqual(
    storage.appendMessage(GROUP_ONE, {
      waId: 'same-id',
      body: 'group one',
      ts: 1,
    }),
    { inserted: true, pruned: 0 }
  )
  assert.deepEqual(
    storage.appendMessage(GROUP_TWO, {
      waId: 'same-id',
      body: 'group two',
      ts: 2,
    }),
    { inserted: true, pruned: 0 }
  )
  assert.deepEqual(
    storage.appendMessage(GROUP_ONE, {
      waId: 'same-id',
      body: 'duplicate',
      ts: 3,
    }),
    { inserted: false, pruned: 0 }
  )
  assert.deepEqual(
    storage.appendMessage(GROUP_ONE, {
      waId: 'blank',
      body: '   ',
      ts: 4,
    }),
    { inserted: false, pruned: 0 }
  )

  assert.deepEqual(
    storage.loadMessages(GROUP_ONE).map((message) => message.body),
    ['group one']
  )
  assert.deepEqual(
    storage.loadMessages(GROUP_TWO).map((message) => message.body),
    ['group two']
  )
  assert.equal(storage.getMessageCount(GROUP_ONE), 1)
  assert.ok(existsSync(path.join(dataDir, 'groups', `${first.fileKey}.sqlite`)))
})

test('oldest messages are pruned in batches once the cap is exceeded', (t) => {
  const storage = openStorage(t, createDataDir(t), {
    maxMessagesPerGroup: 4,
    pruneBatchSize: 2,
  })
  storage.addGroup(GROUP_ONE)

  const initial = addMessages(storage, GROUP_ONE, ['m1', 'm2', 'm3', 'm4'])
  assert.deepEqual(
    initial.map((result) => result.pruned),
    [0, 0, 0, 0]
  )

  const fifth = storage.appendMessage(GROUP_ONE, {
    waId: 'wa-5',
    body: 'm5',
    ts: 5,
  })
  assert.deepEqual(fifth, { inserted: true, pruned: 2 })
  assert.deepEqual(
    storage.loadMessages(GROUP_ONE).map((message) => message.body),
    ['m3', 'm4', 'm5']
  )

  assert.deepEqual(
    storage.appendMessage(GROUP_ONE, {
      waId: 'wa-5',
      body: 'm5',
      ts: 5,
    }),
    { inserted: false, pruned: 0 }
  )

  assert.equal(
    storage.appendMessage(GROUP_ONE, {
      waId: 'wa-6',
      body: 'm6',
      ts: 6,
    }).pruned,
    0
  )
  assert.equal(
    storage.appendMessage(GROUP_ONE, {
      waId: 'wa-7',
      body: 'm7',
      ts: 7,
    }).pruned,
    2
  )
  assert.deepEqual(
    storage.loadMessages(GROUP_ONE).map((message) => message.body),
    ['m5', 'm6', 'm7']
  )
})

test('a message batch deduplicates, skips blanks, and enforces the cap once', (t) => {
  const storage = openStorage(t, createDataDir(t), {
    maxMessagesPerGroup: 4,
    pruneBatchSize: 2,
  })
  storage.addGroup(GROUP_ONE)
  addMessages(storage, GROUP_ONE, ['existing'])

  const result = storage.appendMessages(GROUP_ONE, [
    { waId: 'wa-1', body: 'duplicate', ts: 2 },
    { waId: 'batch-1', body: 'first', ts: 3 },
    { waId: 'batch-blank', body: '   ', ts: 4 },
    { waId: 'batch-1', body: 'duplicate in batch', ts: 5 },
    { waId: 'batch-2', body: 'second', ts: 6 },
    { waId: 'batch-3', body: 'third', ts: 7 },
    { waId: 'batch-4', body: 'fourth', ts: 8 },
  ])

  assert.deepEqual(result, { inserted: 4, pruned: 2 })
  assert.deepEqual(
    storage.loadMessages(GROUP_ONE).map((message) => message.body),
    ['second', 'third', 'fourth']
  )
  assert.deepEqual(
    storage.appendMessages(GROUP_ONE, [
      { waId: 'batch-2', body: 'second', ts: 9 },
      { waId: 'batch-5', body: '   ', ts: 10 },
    ]),
    { inserted: 0, pruned: 0 }
  )
  assert.equal(storage.getMessageCount(GROUP_ONE), 3)
})

test('messages and group settings survive reopen and honor a lower cap', (t) => {
  const dataDir = createDataDir(t)
  const first = openStorage(t, dataDir)
  first.addGroup(GROUP_ONE)
  first.setProbability(GROUP_ONE, 42.5)
  addMessages(first, GROUP_ONE, ['old', 'recent'])
  first.close()

  const second = openStorage(t, dataDir, {
    maxMessagesPerGroup: 1,
    pruneBatchSize: 1,
  })
  assert.equal(second.getGroup(GROUP_ONE).probability, 42.5)
  assert.equal(second.getGroup(GROUP_ONE).enabled, true)
  assert.deepEqual(
    second.loadMessages(GROUP_ONE).map((message) => message.body),
    ['recent']
  )
  second.appendMessage(GROUP_ONE, {
    waId: 'wa-3',
    body: 'newest',
    ts: 3,
  })
  assert.deepEqual(
    second.loadMessages(GROUP_ONE).map((message) => message.body),
    ['newest']
  )
})

test('remove keeps history and reset purges it without changing settings', (t) => {
  const storage = openStorage(t, createDataDir(t))
  storage.addGroup(GROUP_ONE)
  storage.setProbability(GROUP_ONE, 25)
  addMessages(storage, GROUP_ONE, ['keep one', 'keep two'])

  storage.disableGroup(GROUP_ONE)
  assert.deepEqual(
    storage.loadMessages(GROUP_ONE).map((message) => message.body),
    ['keep one', 'keep two']
  )

  const resetDisabled = storage.resetGroup(GROUP_ONE)
  assert.equal(resetDisabled.existed, true)
  assert.equal(resetDisabled.removed, 2)
  assert.equal(storage.getGroup(GROUP_ONE).enabled, false)
  assert.equal(storage.getGroup(GROUP_ONE).probability, 25)
  assert.equal(storage.getMessageCount(GROUP_ONE), 0)

  const resumed = storage.addGroup(GROUP_ONE)
  assert.equal(resumed.status, 'resumed')
  assert.equal(resumed.group.probability, 25)
  assert.deepEqual(storage.loadMessages(GROUP_ONE), [])

  addMessages(storage, GROUP_ONE, ['fresh'])
  const resetEnabled = storage.resetGroup(GROUP_ONE)
  assert.equal(resetEnabled.existed, true)
  assert.equal(resetEnabled.removed, 1)
  assert.equal(storage.getGroup(GROUP_ONE).enabled, true)
  assert.deepEqual(storage.loadMessages(GROUP_ONE), [])
  assert.deepEqual(storage.resetGroup(GROUP_TWO), {
    existed: false,
    removed: 0,
    group: null,
  })
})
