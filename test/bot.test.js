import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { MarkovBot } from '../src/bot.js'
import { COMMAND_PREFIX, loadConfig } from '../src/config.js'
import { Storage } from '../src/storage.js'

const GROUP_A = '120363000000000001@g.us'
const GROUP_B = '120363000000000002@g.us'
const ADMIN_A = '551100000001@c.us'
const MEMBER_A = '551100000002@c.us'
const ADMIN_B = '551100000003@c.us'
const MEMBER_B = '551100000004@c.us'

const silentLogger = {
  error() {},
  warn() {},
  log() {},
}

function participant(id, overrides = {}) {
  return { id, isAdmin: false, isSuperAdmin: false, ...overrides }
}

function createWorld(t, options = {}) {
  const dataDir = mkdtempSync(path.join(tmpdir(), 'wa-markov-bot-'))
  const config = loadConfig(
    {
      DATA_DIR: dataDir,
      MAX_MESSAGES_PER_GROUP: String(options.maxMessagesPerGroup ?? 2000),
      RATE_LIMIT_MAX_MESSAGES: String(options.rateLimitMaxMessages ?? 20),
      RATE_LIMIT_WINDOW_SECONDS: String(options.rateLimitWindowSeconds ?? 60),
    },
    dataDir
  )
  const storage = new Storage(config)
  storage.open()

  const client = {
    chats: new Map(),
    sent: [],
    async getChatById(groupId) {
      return this.chats.get(groupId)
    },
    async sendMessage(groupId, text) {
      this.sent.push({ groupId, text })
      return { id: { _serialized: `out-${this.sent.length}` } }
    },
    on() {},
  }

  const bot = new MarkovBot({
    client,
    storage,
    config,
    random: options.random ?? (() => 0.99),
    logger: silentLogger,
  })
  bot.loadGroups()

  t.after(() => {
    try {
      storage.close()
    } finally {
      rmSync(dataDir, { recursive: true, force: true })
    }
  })

  let sequence = 0
  const makeMessage = (overrides = {}) => {
    const replies = []
    const message = {
      id: { _serialized: `wa-message-${++sequence}` },
      from: GROUP_A,
      author: MEMBER_A,
      fromMe: false,
      body: '',
      timestamp: 1_700_000_000 + sequence,
      ...overrides,
      replies,
    }
    message.reply = async (text) => {
      replies.push(text)
    }
    message.getContact = async () => {
      const author = String(message.author ?? '')
      return {
        id: { _serialized: author },
        number: author.endsWith('@c.us') ? author.slice(0, -5) : undefined,
      }
    }
    return message
  }

  const addChat = (groupId, participants, history = []) => {
    const chat = {
      isGroup: true,
      participants,
      history,
      fetchCalls: [],
      async fetchMessages(options) {
        this.fetchCalls.push(options)
        return this.history
      },
    }
    client.chats.set(groupId, chat)
    return chat
  }

  return { config, storage, client, bot, makeMessage, addChat }
}

function addStandardChat(
  world,
  groupId = GROUP_A,
  adminId = ADMIN_A,
  memberId = MEMBER_A,
  history = []
) {
  return world.addChat(
    groupId,
    [
      participant({ _serialized: adminId }, { isAdmin: true }),
      participant({ _serialized: memberId }),
    ],
    history
  )
}

async function send(world, overrides = {}) {
  const message = world.makeMessage(overrides)
  await world.bot.handleMessage(message)
  return message
}

test('ignores DMs, own messages, and groups that are not enabled', async (t) => {
  const world = createWorld(t)

  const dm = await send(world, {
    from: '551100000099@c.us',
    body: `${COMMAND_PREFIX} help`,
  })
  const own = await send(world, {
    fromMe: true,
    author: ADMIN_A,
    body: 'hello',
  })
  const notConfigured = await send(world, {
    from: GROUP_B,
    body: 'hello',
  })

  assert.deepEqual(dm.replies, [])
  assert.deepEqual(own.replies, [])
  assert.deepEqual(notConfigured.replies, [])
  assert.equal(world.client.sent.length, 0)
  assert.equal(world.storage.getGroup(GROUP_A), null)
  assert.equal(world.storage.getMessageCount(GROUP_A), 0)
})

test('group admins manage the lifecycle while members are denied', async (t) => {
  const world = createWorld(t)
  const chat = addStandardChat(world)

  const denied = await send(world, {
    body: `${COMMAND_PREFIX} groups add`,
  })
  assert.deepEqual(denied.replies, ['Only group admins can use this command.'])
  assert.equal(world.storage.getGroup(GROUP_A), null)

  const added = await send(world, {
    author: ADMIN_A,
    body: `${COMMAND_PREFIX} groups add`,
  })
  assert.equal(
    added.replies.at(-1),
    'Group enabled. I will learn from messages here, with a 5% chance to reply automatically.'
  )
  assert.equal(world.storage.getGroup(GROUP_A).enabled, true)
  assert.equal(world.storage.getGroup(GROUP_A).probability, 5)

  const addedAgain = await send(world, {
    author: ADMIN_A,
    body: `${COMMAND_PREFIX} groups add`,
  })
  assert.deepEqual(addedAgain.replies, ['This group is already enabled.'])
  assert.equal(chat.fetchCalls.length, 1)

  await send(world, {
    author: MEMBER_A,
    id: { _serialized: 'learn-1' },
    body: 'hello world',
  })
  await send(world, {
    author: MEMBER_A,
    id: { _serialized: 'learn-2' },
    body: 'hello there',
  })
  assert.equal(world.storage.getMessageCount(GROUP_A), 2)
  assert.equal(world.bot.models.get(GROUP_A).stats().messages, 2)
  assert.equal(world.client.sent.length, 0)

  const triggered = await send(world, {
    author: ADMIN_A,
    body: `${COMMAND_PREFIX} trigger`,
  })
  assert.deepEqual(triggered.replies, [])
  assert.deepEqual(world.client.sent, [
    { groupId: GROUP_A, text: 'hello there' },
  ])

  const setProbability = await send(world, {
    author: ADMIN_A,
    body: `${COMMAND_PREFIX} probability 15.5`,
  })
  assert.deepEqual(setProbability.replies, [
    'Trigger probability set to 15.5%.',
  ])
  const getProbability = await send(world, {
    author: ADMIN_A,
    body: `${COMMAND_PREFIX} probability`,
  })
  assert.deepEqual(getProbability.replies, ['Trigger probability: 15.5%.'])

  const removed = await send(world, {
    author: ADMIN_A,
    body: `${COMMAND_PREFIX} groups remove`,
  })
  assert.deepEqual(removed.replies, [
    `Group disabled. Saved history was kept; use ${COMMAND_PREFIX} reset confirm to delete it.`,
  ])
  const removedAgain = await send(world, {
    author: ADMIN_A,
    body: `${COMMAND_PREFIX} groups remove`,
  })
  assert.deepEqual(removedAgain.replies, ['This group is already disabled.'])
  assert.equal(world.storage.getGroup(GROUP_A).enabled, false)
  assert.equal(world.storage.getMessageCount(GROUP_A), 2)
  assert.equal(world.bot.models.has(GROUP_A), false)

  const disabledTrigger = await send(world, {
    author: ADMIN_A,
    body: `${COMMAND_PREFIX} trigger`,
  })
  assert.deepEqual(disabledTrigger.replies, [
    `This group is not enabled. Use ${COMMAND_PREFIX} groups add first.`,
  ])

  await send(world, {
    author: MEMBER_A,
    id: { _serialized: 'ignored-1' },
    body: 'ignored after remove',
  })
  assert.equal(world.storage.getMessageCount(GROUP_A), 2)
  assert.equal(world.client.sent.length, 1)

  const statsDisabled = await send(world, {
    author: ADMIN_A,
    body: `${COMMAND_PREFIX} stats`,
  })
  assert.equal(
    statsDisabled.replies[0],
    [
      'Status: disabled',
      'Saved messages: 2/2000',
      'Trigger probability: 15.5%',
    ].join('\n')
  )

  const resumed = await send(world, {
    author: ADMIN_A,
    body: `${COMMAND_PREFIX} groups add`,
  })
  assert.deepEqual(resumed.replies, [
    'Group enabled again. Restored 2 saved messages.',
  ])
  assert.equal(world.bot.models.get(GROUP_A).stats().messages, 2)
  assert.equal(world.storage.getGroup(GROUP_A).probability, 15.5)

  await send(world, {
    author: ADMIN_A,
    body: `${COMMAND_PREFIX} trigger`,
  })
  assert.equal(world.client.sent.length, 2)
  assert.deepEqual(world.client.sent.at(-1), {
    groupId: GROUP_A,
    text: 'hello there',
  })

  const resetPrompt = await send(world, {
    author: ADMIN_A,
    body: `${COMMAND_PREFIX} reset`,
  })
  assert.match(resetPrompt.replies[0], /reset confirm to proceed/)
  assert.equal(world.storage.getMessageCount(GROUP_A), 2)

  const reset = await send(world, {
    author: ADMIN_A,
    body: `${COMMAND_PREFIX} reset confirm`,
  })
  assert.deepEqual(reset.replies, [
    'Saved messages and learned context were deleted for this group.',
  ])
  assert.equal(world.storage.getGroup(GROUP_A).enabled, true)
  assert.equal(world.storage.getGroup(GROUP_A).probability, 15.5)
  assert.equal(world.storage.getMessageCount(GROUP_A), 0)
  assert.equal(world.bot.models.get(GROUP_A).stats().messages, 0)

  const emptyTrigger = await send(world, {
    author: ADMIN_A,
    body: `${COMMAND_PREFIX} trigger`,
  })
  assert.deepEqual(emptyTrigger.replies, [
    'Nothing learned yet. Send some messages in this group first.',
  ])
  assert.equal(world.client.sent.length, 2)
})

test('groups add imports recent history and is immediately ready to trigger', async (t) => {
  const world = createWorld(t, { maxMessagesPerGroup: 10 })
  const chat = addStandardChat(world, GROUP_A, ADMIN_A, MEMBER_A, [
    {
      id: { _serialized: 'hist-command' },
      fromMe: false,
      body: `${COMMAND_PREFIX} trigger`,
      timestamp: 10,
    },
    {
      id: { _serialized: 'hist-own' },
      fromMe: true,
      body: 'own reply',
      timestamp: 11,
    },
    {
      id: { _serialized: 'hist-blank' },
      fromMe: false,
      body: '   ',
      timestamp: 12,
    },
    {
      id: { _serialized: 'hist-1' },
      fromMe: false,
      body: 'alpha beta',
      timestamp: 13,
    },
    {
      id: { _serialized: 'hist-2' },
      fromMe: false,
      body: 'gamma delta',
      timestamp: 14,
    },
    {
      id: { _serialized: 'hist-3' },
      fromMe: false,
      body: 'gamma epsilon',
      timestamp: 15,
    },
  ])

  const added = await send(world, {
    author: ADMIN_A,
    body: `${COMMAND_PREFIX} groups add`,
  })

  assert.deepEqual(chat.fetchCalls, [{ limit: 10, fromMe: false }])
  assert.deepEqual(added.replies, [
    'Group enabled. Imported 3 recent messages. I will learn from messages here, with a 5% chance to reply automatically.',
  ])
  assert.deepEqual(
    world.storage.loadMessages(GROUP_A).map((message) => message.body),
    ['alpha beta', 'gamma delta', 'gamma epsilon']
  )
  assert.deepEqual(
    world.storage.loadMessages(GROUP_A).map((message) => message.ts),
    [13, 14, 15]
  )
  assert.equal(world.bot.models.get(GROUP_A).stats().messages, 3)

  const triggered = await send(world, {
    author: ADMIN_A,
    body: `${COMMAND_PREFIX} trigger`,
  })
  assert.deepEqual(triggered.replies, [])
  assert.deepEqual(world.client.sent, [
    { groupId: GROUP_A, text: 'gamma epsilon' },
  ])
})

test('groups add still enables the group when history cannot be read', async (t) => {
  const world = createWorld(t)
  const chat = addStandardChat(world)
  chat.fetchMessages = async () => {
    throw new Error('history unavailable')
  }

  const added = await send(world, {
    author: ADMIN_A,
    body: `${COMMAND_PREFIX} groups add`,
  })

  assert.deepEqual(added.replies, [
    'Group enabled. Could not read recent messages from WhatsApp. I will learn from messages here, with a 5% chance to reply automatically.',
  ])
  assert.equal(world.storage.getGroup(GROUP_A).enabled, true)
  assert.deepEqual(world.storage.loadMessages(GROUP_A), [])

  await send(world, {
    author: MEMBER_A,
    id: { _serialized: 'after-failure' },
    body: 'live message',
  })
  assert.equal(world.bot.models.get(GROUP_A).stats().messages, 1)
  assert.equal(world.storage.getMessageCount(GROUP_A), 1)
})

test('resuming a group backfills missed history without duplicating saved messages', async (t) => {
  const world = createWorld(t)
  const chat = addStandardChat(world)

  await send(world, {
    author: ADMIN_A,
    body: `${COMMAND_PREFIX} groups add`,
  })
  await send(world, {
    author: MEMBER_A,
    id: { _serialized: 'live-1' },
    body: 'saved line',
  })
  await send(world, {
    author: ADMIN_A,
    body: `${COMMAND_PREFIX} groups remove`,
  })
  assert.equal(world.storage.getMessageCount(GROUP_A), 1)

  chat.history = [
    {
      id: { _serialized: 'live-1' },
      fromMe: false,
      body: 'saved line',
      timestamp: 1,
    },
    {
      id: { _serialized: 'missed-1' },
      fromMe: false,
      body: 'missed line',
      timestamp: 2,
    },
  ]

  const resumed = await send(world, {
    author: ADMIN_A,
    body: `${COMMAND_PREFIX} groups add`,
  })

  assert.deepEqual(resumed.replies, [
    'Group enabled again. Restored 1 saved message and imported 1 recent message.',
  ])
  assert.deepEqual(
    world.storage.loadMessages(GROUP_A).map((message) => message.body),
    ['saved line', 'missed line']
  )
  assert.equal(world.bot.models.get(GROUP_A).stats().messages, 2)

  await send(world, {
    author: ADMIN_A,
    body: `${COMMAND_PREFIX} trigger`,
  })
  assert.deepEqual(world.client.sent.at(-1), {
    groupId: GROUP_A,
    text: 'missed line',
  })
})

test('admin checks support superadmins, $1 ids, and contact fallback', async (t) => {
  const world = createWorld(t)
  const superId = 'super@lid'
  world.addChat(GROUP_A, [participant({ $1: superId }, { isSuperAdmin: true })])

  const addedBySuper = await send(world, {
    author: superId,
    body: `${COMMAND_PREFIX} groups add`,
  })
  assert.match(addedBySuper.replies.at(-1), /^Group enabled\./)

  const lidId = 'lid-user@lid'
  const phoneAdminId = '5511999999999@c.us'
  world.addChat(GROUP_B, [
    participant({ _serialized: phoneAdminId }, { isAdmin: true }),
  ])

  const fallbackMessage = world.makeMessage({
    from: GROUP_B,
    author: lidId,
    body: `${COMMAND_PREFIX} groups add`,
  })
  fallbackMessage.getContact = async () => ({
    id: { _serialized: lidId },
    number: '5511999999999',
  })
  await world.bot.handleMessage(fallbackMessage)

  assert.match(fallbackMessage.replies.at(-1), /^Group enabled\./)
  assert.equal(world.storage.getGroup(GROUP_B).enabled, true)
})

test('automatic triggers respect probability and ignore duplicates and blanks', async (t) => {
  const world = createWorld(t)
  addStandardChat(world)

  await send(world, {
    author: ADMIN_A,
    body: `${COMMAND_PREFIX} groups add`,
  })
  await send(world, {
    author: ADMIN_A,
    body: `${COMMAND_PREFIX} probability 100`,
  })
  assert.equal(world.client.sent.length, 0)

  await send(world, {
    id: { _serialized: 'auto-1' },
    body: 'alpha beta',
  })
  assert.equal(world.storage.getMessageCount(GROUP_A), 1)
  assert.deepEqual(world.client.sent, [
    { groupId: GROUP_A, text: 'alpha beta' },
  ])

  await send(world, {
    id: { _serialized: 'auto-1' },
    body: 'alpha beta',
  })
  await send(world, {
    id: { _serialized: 'blank-1' },
    body: '   ',
  })
  assert.equal(world.storage.getMessageCount(GROUP_A), 1)
  assert.equal(world.bot.models.get(GROUP_A).stats().messages, 1)
  assert.equal(world.client.sent.length, 1)

  await send(world, {
    author: ADMIN_A,
    body: `${COMMAND_PREFIX} probability 0`,
  })
  await send(world, {
    id: { _serialized: 'auto-2' },
    body: 'gamma delta',
  })
  assert.equal(world.storage.getMessageCount(GROUP_A), 2)
  assert.equal(world.bot.models.get(GROUP_A).stats().messages, 2)
  assert.equal(world.client.sent.length, 1)
})

test('reaching the cap prunes old rows and rebuilds without double counting', async (t) => {
  const world = createWorld(t, { maxMessagesPerGroup: 3 })
  addStandardChat(world)

  await send(world, {
    author: ADMIN_A,
    body: `${COMMAND_PREFIX} groups add`,
  })
  await send(world, { id: { _serialized: 'cap-1' }, body: 'old one' })
  await send(world, { id: { _serialized: 'cap-2' }, body: 'old two' })
  await send(world, { id: { _serialized: 'cap-3' }, body: 'old three' })
  assert.equal(world.bot.models.get(GROUP_A).stats().messages, 3)

  await send(world, { id: { _serialized: 'cap-4' }, body: 'new four' })

  assert.deepEqual(
    world.storage.loadMessages(GROUP_A).map((message) => message.body),
    ['old two', 'old three', 'new four']
  )
  assert.equal(world.bot.models.get(GROUP_A).stats().messages, 3)

  const stats = await send(world, {
    author: ADMIN_A,
    body: `${COMMAND_PREFIX} stats`,
  })
  assert.match(stats.replies[0], /Saved messages: 3\/3/)

  await send(world, {
    author: ADMIN_A,
    body: `${COMMAND_PREFIX} trigger`,
  })
  assert.deepEqual(world.client.sent, [{ groupId: GROUP_A, text: 'new four' }])
})

test('groups keep separate histories and generated models', async (t) => {
  const world = createWorld(t)
  addStandardChat(world, GROUP_A, ADMIN_A, MEMBER_A)
  addStandardChat(world, GROUP_B, ADMIN_B, MEMBER_B)

  await send(world, {
    author: ADMIN_A,
    body: `${COMMAND_PREFIX} groups add`,
  })
  await send(world, {
    from: GROUP_B,
    author: ADMIN_B,
    body: `${COMMAND_PREFIX} groups add`,
  })

  await send(world, {
    from: GROUP_A,
    author: MEMBER_A,
    id: { _serialized: 'same-id' },
    body: 'apple banana',
  })
  await send(world, {
    from: GROUP_B,
    author: MEMBER_B,
    id: { _serialized: 'same-id' },
    body: 'carrot soup',
  })

  assert.deepEqual(
    world.storage.loadMessages(GROUP_A).map((message) => message.body),
    ['apple banana']
  )
  assert.deepEqual(
    world.storage.loadMessages(GROUP_B).map((message) => message.body),
    ['carrot soup']
  )
  assert.equal(world.bot.models.get(GROUP_A).stats().messages, 1)
  assert.equal(world.bot.models.get(GROUP_B).stats().messages, 1)

  await send(world, {
    from: GROUP_A,
    author: ADMIN_A,
    body: `${COMMAND_PREFIX} trigger`,
  })
  await send(world, {
    from: GROUP_B,
    author: ADMIN_B,
    body: `${COMMAND_PREFIX} trigger`,
  })

  assert.deepEqual(world.client.sent, [
    { groupId: GROUP_A, text: 'apple banana' },
    { groupId: GROUP_B, text: 'carrot soup' },
  ])
})

test('help is public, groups list is gone, and probability input is validated', async (t) => {
  const world = createWorld(t)
  addStandardChat(world)

  const help = await send(world, { body: `${COMMAND_PREFIX} help` })
  assert.match(help.replies[0], /Available commands/)
  assert.doesNotMatch(help.replies[0], /groups list/)

  const barePrefix = await send(world, { body: COMMAND_PREFIX })
  assert.match(barePrefix.replies[0], /Available commands/)

  const list = await send(world, {
    author: ADMIN_A,
    body: `${COMMAND_PREFIX} groups list`,
  })
  assert.deepEqual(list.replies, [
    `Usage: ${COMMAND_PREFIX} groups add | remove`,
  ])
  assert.equal(world.storage.getGroup(GROUP_A), null)

  await send(world, {
    author: ADMIN_A,
    body: `${COMMAND_PREFIX} groups add`,
  })

  for (const value of ['101', '5.555', 'abc', '-1']) {
    const invalid = await send(world, {
      author: ADMIN_A,
      body: `${COMMAND_PREFIX} probability ${value}`,
    })
    assert.match(invalid.replies[0], /Probability/)
  }
  const tooManyArgs = await send(world, {
    author: ADMIN_A,
    body: `${COMMAND_PREFIX} probability 5 6`,
  })
  assert.match(tooManyArgs.replies[0], /Usage:/)
  assert.equal(world.storage.getGroup(GROUP_A).probability, 5)

  const denied = await send(world, {
    author: MEMBER_A,
    body: `${COMMAND_PREFIX} probability 10`,
  })
  assert.deepEqual(denied.replies, ['Only group admins can use this command.'])
  assert.equal(world.storage.getGroup(GROUP_A).probability, 5)

  const set = await send(world, {
    author: ADMIN_A,
    body: `${COMMAND_PREFIX} probability 12.34`,
  })
  assert.deepEqual(set.replies, ['Trigger probability set to 12.34%.'])

  const stats = await send(world, {
    author: ADMIN_A,
    body: `${COMMAND_PREFIX} stats`,
  })
  assert.equal(
    stats.replies[0],
    [
      'Status: enabled',
      'Saved messages: 0/2000',
      'Trigger probability: 12.34%',
      'Vocabulary: 0 words',
      'Markov states: 0',
      'Transitions: 0',
    ].join('\n')
  )

  const unknown = await send(world, {
    author: ADMIN_A,
    body: `${COMMAND_PREFIX} nonsense`,
  })
  assert.deepEqual(unknown.replies, [
    `Unknown command. Use ${COMMAND_PREFIX} help.`,
  ])
})

test('spam guard caps automatic replies per group while still learning', async (t) => {
  const world = createWorld(t, { rateLimitMaxMessages: 5 })
  addStandardChat(world)

  await send(world, {
    author: ADMIN_A,
    body: `${COMMAND_PREFIX} groups add`,
  })
  await send(world, {
    author: ADMIN_A,
    body: `${COMMAND_PREFIX} probability 100`,
  })

  for (let index = 1; index <= 4; index += 1) {
    await send(world, {
      author: MEMBER_A,
      id: { _serialized: `burst-${index}` },
      body: `burst message ${index}`,
    })
  }

  assert.equal(world.storage.getMessageCount(GROUP_A), 4)
  assert.equal(world.bot.models.get(GROUP_A).stats().messages, 4)
  assert.equal(world.client.sent.length, 3)
})

test('spam guard limits manual triggers and throttles limit notices', async (t) => {
  const world = createWorld(t, { rateLimitMaxMessages: 4 })
  addStandardChat(world)

  await send(world, {
    author: ADMIN_A,
    body: `${COMMAND_PREFIX} groups add`,
  })
  await send(world, {
    author: MEMBER_A,
    id: { _serialized: 'manual-seed' },
    body: 'trigger text',
  })

  for (let index = 1; index <= 3; index += 1) {
    await send(world, {
      author: ADMIN_A,
      body: `${COMMAND_PREFIX} trigger`,
    })
  }
  assert.equal(world.client.sent.length, 3)

  const limited = await send(world, {
    author: ADMIN_A,
    body: `${COMMAND_PREFIX} trigger`,
  })
  assert.match(
    limited.replies[0],
    /^Rate limit reached for this group\. Try again in \d+s\.$/
  )
  assert.equal(limited.replies.length, 1)
  assert.equal(world.client.sent.length, 3)

  const limitedAgain = await send(world, {
    author: ADMIN_A,
    body: `${COMMAND_PREFIX} trigger`,
  })
  assert.deepEqual(limitedAgain.replies, [])
  assert.equal(world.client.sent.length, 3)

  const stats = await send(world, {
    author: ADMIN_A,
    body: `${COMMAND_PREFIX} stats`,
  })
  assert.deepEqual(stats.replies, [])
})
