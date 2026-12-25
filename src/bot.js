import {
  formatProbability,
  helpText,
  parseCommand,
  parseProbability,
} from './commands.js'
import { isGroupJid } from './config.js'
import { MarkovChain } from './markov.js'
import { RateLimiter } from './rate-limit.js'

function normalizeJid(id) {
  if (typeof id === 'string') return id
  if (!id) return null
  return id._serialized ?? id.$1 ?? null
}

function messageId(message) {
  return normalizeJid(message?.id)
}

function unixSeconds(value) {
  const number = Number(value)
  return Number.isFinite(number)
    ? Math.trunc(number)
    : Math.floor(Date.now() / 1000)
}

function pluralize(count, word) {
  return `${count} ${word}${count === 1 ? '' : 's'}`
}

export class MarkovBot {
  constructor({
    client,
    storage,
    config,
    random = Math.random,
    logger = console,
  }) {
    this.client = client
    this.storage = storage
    this.config = config
    this.random = random
    this.logger = logger
    this.models = new Map()
    this.rateLimiter = new RateLimiter({
      maxMessages: config.rateLimitMaxMessages,
      windowMs: config.rateLimitWindowMs,
    })
    this.rateLimitNoticeAt = new Map()
    this.rateLimitWarnAt = new Map()
  }

  bind() {
    this.client.on('message', (message) => {
      this.handleMessage(message).catch((error) => {
        this.logger.error('Failed to process WhatsApp message:', error)
      })
    })
  }

  loadGroups() {
    this.models.clear()
    const groups = this.storage.listEnabledGroups()
    for (const group of groups) {
      this.models.set(group.groupId, this.#rebuildModel(group.groupId))
    }
    return groups.length
  }

  async handleMessage(message) {
    if (!message || message.fromMe) return

    const groupId = message.from
    if (!isGroupJid(groupId)) return

    const command = parseCommand(message.body, this.config.commandPrefix)
    if (command) {
      await this.#handleCommand(message, groupId, command)
      return
    }

    const group = this.storage.getGroup(groupId)
    if (!group?.enabled) return

    await this.#learnAndMaybeTrigger(message, groupId, group)
  }

  async #learnAndMaybeTrigger(message, groupId, group) {
    const body = typeof message.body === 'string' ? message.body : ''
    if (body.trim() === '') return

    const waId = messageId(message)
    if (!waId) return

    const result = this.storage.appendMessage(groupId, {
      waId,
      body,
      ts: unixSeconds(message.timestamp),
    })
    if (!result.inserted) return

    let model
    if (result.pruned > 0 || !this.models.has(groupId)) {
      model = this.#rebuildModel(groupId)
      this.models.set(groupId, model)
    } else {
      model = this.models.get(groupId)
      model.addMessage(body)
    }

    if (!this.#rollTrigger(group.probability)) return

    const text = model.generate(this.random)
    if (!text) return

    try {
      await this.#sendGenerated(groupId, text)
    } catch (error) {
      this.logger.error(
        `Failed to send automatic message to ${groupId}:`,
        error
      )
    }
  }

  async #handleCommand(message, groupId, command) {
    const prefix = this.config.commandPrefix

    if (command.name === 'help') {
      await this.#reply(groupId, message, helpText(prefix))
      return
    }

    const isAdmin = await this.#isGroupAdmin(groupId, message)
    if (!isAdmin) {
      await this.#reply(
        groupId,
        message,
        'Only group admins can use this command.'
      )
      return
    }

    switch (command.name) {
      case 'groups':
        await this.#handleGroupsCommand(message, groupId, command.args, prefix)
        return
      case 'trigger':
        await this.#handleTriggerCommand(message, groupId, command.args, prefix)
        return
      case 'probability':
        await this.#handleProbabilityCommand(
          message,
          groupId,
          command.args,
          prefix
        )
        return
      case 'stats':
        await this.#handleStatsCommand(message, groupId, command.args, prefix)
        return
      case 'reset':
        await this.#handleResetCommand(message, groupId, command.args, prefix)
        return
      default:
        await this.#reply(
          groupId,
          message,
          `Unknown command. Use ${prefix} help.`
        )
    }
  }

  async #handleGroupsCommand(message, groupId, args, prefix) {
    const action = args[0]?.toLowerCase()
    if (args.length !== 1 || (action !== 'add' && action !== 'remove')) {
      await this.#reply(
        groupId,
        message,
        `Usage: ${prefix} groups add | remove`
      )
      return
    }

    if (action === 'remove') {
      const result = this.storage.disableGroup(groupId)
      this.models.delete(groupId)

      if (!result) {
        await this.#reply(groupId, message, 'This group is not enabled.')
      } else if (!result.changed) {
        await this.#reply(groupId, message, 'This group is already disabled.')
      } else {
        await this.#reply(
          groupId,
          message,
          `Group disabled. Saved history was kept; use ${prefix} reset confirm to delete it.`
        )
      }
      return
    }

    const result = this.storage.addGroup(groupId)
    if (result.status === 'already_enabled') {
      if (!this.models.has(groupId)) {
        this.models.set(groupId, this.#rebuildModel(groupId))
      }
      await this.#reply(groupId, message, 'This group is already enabled.')
      return
    }

    let model = this.#rebuildModel(groupId)
    this.models.set(groupId, model)
    const previousCount = model.stats().messages
    const history = await this.#importRecentMessages(groupId)

    if (history.inserted > 0) {
      model = this.#rebuildModel(groupId)
      this.models.set(groupId, model)
    }

    if (result.status === 'resumed') {
      if (history.error) {
        await this.#reply(
          groupId,
          message,
          previousCount > 0
            ? `Group enabled again. Restored ${pluralize(previousCount, 'saved message')}, but recent messages could not be read from WhatsApp.`
            : 'Group enabled again, but recent messages could not be read from WhatsApp.'
        )
      } else if (history.inserted > 0) {
        await this.#reply(
          groupId,
          message,
          previousCount > 0
            ? `Group enabled again. Restored ${pluralize(previousCount, 'saved message')} and imported ${pluralize(history.inserted, 'recent message')}.`
            : `Group enabled again. Imported ${pluralize(history.inserted, 'recent message')}.`
        )
      } else {
        await this.#reply(
          groupId,
          message,
          previousCount > 0
            ? `Group enabled again. Restored ${pluralize(previousCount, 'saved message')}.`
            : 'Group enabled again.'
        )
      }
      return
    }

    const probability = formatProbability(result.group.probability)
    if (history.error) {
      await this.#reply(
        groupId,
        message,
        `Group enabled. Could not read recent messages from WhatsApp. I will learn from messages here, with a ${probability} chance to reply automatically.`
      )
      return
    }

    if (history.inserted > 0) {
      await this.#reply(
        groupId,
        message,
        `Group enabled. Imported ${pluralize(history.inserted, 'recent message')}. I will learn from messages here, with a ${probability} chance to reply automatically.`
      )
      return
    }

    await this.#reply(
      groupId,
      message,
      `Group enabled. I will learn from messages here, with a ${probability} chance to reply automatically.`
    )
  }

  async #importRecentMessages(groupId) {
    try {
      const chat = await this.client.getChatById(groupId)
      if (!chat?.isGroup || typeof chat.fetchMessages !== 'function') {
        throw new Error('Group chat history is unavailable')
      }

      const history = await chat.fetchMessages({
        limit: this.config.maxMessagesPerGroup,
        fromMe: false,
      })

      const messages = []
      for (const item of Array.isArray(history) ? history : []) {
        if (!item || item.fromMe) continue
        const body = typeof item.body === 'string' ? item.body : ''
        if (body.trim() === '') continue
        if (parseCommand(body, this.config.commandPrefix)) continue
        const waId = messageId(item)
        if (!waId) continue
        messages.push({
          waId,
          body,
          ts: unixSeconds(item.timestamp),
        })
      }

      if (messages.length === 0) return { inserted: 0, error: false }
      const result = this.storage.appendMessages(groupId, messages)
      return { inserted: result.inserted, error: false }
    } catch (error) {
      this.logger.warn(
        `Failed to import recent messages for ${groupId}:`,
        error
      )
      return { inserted: 0, error: true }
    }
  }

  async #handleTriggerCommand(message, groupId, args, prefix) {
    if (args.length !== 0) {
      await this.#reply(groupId, message, `Usage: ${prefix} trigger`)
      return
    }

    const group = this.storage.getGroup(groupId)
    if (!group?.enabled) {
      await this.#reply(
        groupId,
        message,
        `This group is not enabled. Use ${prefix} groups add first.`
      )
      return
    }

    let model = this.models.get(groupId)
    if (!model) {
      model = this.#rebuildModel(groupId)
      this.models.set(groupId, model)
    }

    const text = model.generate(this.random)
    if (!text) {
      await this.#reply(
        groupId,
        message,
        'Nothing learned yet. Send some messages in this group first.'
      )
      return
    }

    try {
      const decision = await this.#sendGenerated(groupId, text)
      if (!decision.allowed) {
        await this.#notifyRateLimited(groupId, message, decision.retryAfterMs)
      }
    } catch (error) {
      this.logger.error(
        `Failed to send generated message to ${groupId}:`,
        error
      )
      await this.#reply(
        groupId,
        message,
        'Failed to send the generated message.'
      )
    }
  }

  async #handleProbabilityCommand(message, groupId, args, prefix) {
    const group = this.storage.getGroup(groupId)
    if (!group?.enabled) {
      await this.#reply(
        groupId,
        message,
        `This group is not enabled. Use ${prefix} groups add first.`
      )
      return
    }

    if (args.length === 0) {
      await this.#reply(
        groupId,
        message,
        `Trigger probability: ${formatProbability(group.probability)}.`
      )
      return
    }

    const parsed = parseProbability(args)
    if (!parsed.ok) {
      await this.#reply(groupId, message, parsed.error)
      return
    }

    const updated = this.storage.setProbability(groupId, parsed.value)
    await this.#reply(
      groupId,
      message,
      `Trigger probability set to ${formatProbability(updated.probability)}.`
    )
  }

  async #handleStatsCommand(message, groupId, args, prefix) {
    if (args.length !== 0) {
      await this.#reply(groupId, message, `Usage: ${prefix} stats`)
      return
    }

    const group = this.storage.getGroup(groupId)
    if (!group) {
      await this.#reply(groupId, message, 'This group has no saved data.')
      return
    }

    const stored = this.storage.getMessageCount(groupId)
    const lines = [
      `Status: ${group.enabled ? 'enabled' : 'disabled'}`,
      `Saved messages: ${stored}/${this.config.maxMessagesPerGroup}`,
      `Trigger probability: ${formatProbability(group.probability)}`,
    ]

    if (group.enabled) {
      const model = this.models.get(groupId)
      if (model) {
        const stats = model.stats()
        lines.push(
          `Vocabulary: ${pluralize(stats.vocabulary, 'word')}`,
          `Markov states: ${stats.states}`,
          `Transitions: ${stats.transitions}`
        )
      }
    }

    await this.#reply(groupId, message, lines.join('\n'))
  }

  async #handleResetCommand(message, groupId, args, prefix) {
    const confirmed = args.length === 1 && args[0].toLowerCase() === 'confirm'
    if (!confirmed) {
      await this.#reply(
        groupId,
        message,
        `This deletes all saved messages and learned context for this group. Use ${prefix} reset confirm to proceed.`
      )
      return
    }

    const result = this.storage.resetGroup(groupId)
    if (!result.existed) {
      await this.#reply(groupId, message, 'This group has no saved messages.')
      return
    }

    if (result.group.enabled) {
      this.models.set(groupId, this.#newModel())
    } else {
      this.models.delete(groupId)
    }

    await this.#reply(
      groupId,
      message,
      'Saved messages and learned context were deleted for this group.'
    )
  }

  #consumeOutbound(groupId) {
    const decision = this.rateLimiter.consume(groupId)
    if (!decision.allowed) {
      this.#warnRateLimited(groupId)
    }
    return decision
  }

  async #reply(groupId, message, text) {
    if (!this.#consumeOutbound(groupId).allowed) return false
    await message.reply(text)
    return true
  }

  async #sendGenerated(groupId, text) {
    const decision = this.#consumeOutbound(groupId)
    if (!decision.allowed) return decision
    await this.client.sendMessage(groupId, text)
    return decision
  }

  #warnRateLimited(groupId) {
    const now = this.rateLimiter.now()
    const last = this.rateLimitWarnAt.get(groupId)
    if (last !== undefined && now - last < this.rateLimiter.windowMs) return
    this.rateLimitWarnAt.set(groupId, now)
    this.logger.warn(
      `Outbound rate limit reached for ${groupId}; dropping excess bot messages.`
    )
  }

  async #notifyRateLimited(groupId, message, retryAfterMs) {
    const now = this.rateLimiter.now()
    const last = this.rateLimitNoticeAt.get(groupId)
    if (last !== undefined && now - last < this.rateLimiter.windowMs) return
    this.rateLimitNoticeAt.set(groupId, now)
    const seconds = Math.max(1, Math.ceil(retryAfterMs / 1000))
    await message.reply(
      `Rate limit reached for this group. Try again in ${seconds}s.`
    )
  }

  async #isGroupAdmin(groupId, message) {
    const chat = await this.client.getChatById(groupId)
    if (!chat?.isGroup || !Array.isArray(chat.participants)) return false

    const senderIds = new Set()
    const addSenderId = (id) => {
      const normalized = normalizeJid(id)
      if (normalized) senderIds.add(normalized)
    }
    const findParticipant = () =>
      chat.participants.find((participant) =>
        senderIds.has(normalizeJid(participant?.id))
      )

    addSenderId(message.author)
    let participant = findParticipant()

    if (!participant && typeof message.getContact === 'function') {
      try {
        const contact = await message.getContact()
        addSenderId(contact?.id)
        if (contact?.number) senderIds.add(`${contact.number}@c.us`)
        participant = findParticipant()
      } catch {
        // Contact lookup is a best-effort fallback for LID-addressed groups.
      }
    }

    return Boolean(
      participant && (participant.isAdmin || participant.isSuperAdmin)
    )
  }

  #newModel() {
    return new MarkovChain({ maxWords: this.config.maxGeneratedWords })
  }

  #rebuildModel(groupId) {
    const model = this.#newModel()
    for (const saved of this.storage.loadMessages(groupId)) {
      model.addMessage(saved.body)
    }
    return model
  }

  #rollTrigger(probability) {
    if (probability <= 0) return false
    if (probability >= 100) return true
    return this.random() * 100 < probability
  }
}
