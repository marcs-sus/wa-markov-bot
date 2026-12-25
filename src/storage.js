import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, rmSync } from 'node:fs'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { DEFAULT_PROBABILITY, isGroupJid } from './config.js'

const REGISTRY_SCHEMA_VERSION = 1
const GROUP_SCHEMA_VERSION = '1'

export function hashGroupId(groupId) {
  return createHash('sha256').update(groupId).digest('hex')
}

function assertGroupId(groupId) {
  if (!isGroupJid(groupId)) {
    throw new Error(`Invalid group id: ${String(groupId)}`)
  }
}

function openDatabase(filePath) {
  const db = new DatabaseSync(filePath)
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA synchronous = FULL;
  `)
  return db
}

function mapGroupRow(row) {
  if (!row) return null
  return {
    groupId: row.groupId,
    fileKey: row.fileKey,
    enabled: Boolean(row.enabled),
    probability: Number(row.probability),
    addedAt: Number(row.addedAt),
  }
}

function runInTransaction(db, callback) {
  db.exec('BEGIN IMMEDIATE')
  try {
    const result = callback()
    db.exec('COMMIT')
    return result
  } catch (error) {
    try {
      db.exec('ROLLBACK')
    } catch {
      // The transaction was already closed by SQLite.
    }
    throw error
  }
}

class GroupStore {
  constructor({ dbPath, groupId, maxMessages, pruneBatchSize }) {
    this.dbPath = dbPath
    this.groupId = groupId
    this.maxMessages = maxMessages
    this.pruneBatchSize = Math.min(maxMessages, Math.max(1, pruneBatchSize))
    this.db = null
    this.statements = null
    this.#open()
  }

  #open() {
    this.db = openDatabase(this.dbPath)
    try {
      this.db.exec(`
        CREATE TABLE IF NOT EXISTS meta (
          key TEXT PRIMARY KEY,
          value TEXT NOT NULL
        );

        CREATE TABLE IF NOT EXISTS messages (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          wa_id TEXT NOT NULL UNIQUE,
          body TEXT NOT NULL,
          ts INTEGER NOT NULL
        );
      `)

      this.statements = {
        getMeta: this.db.prepare('SELECT value FROM meta WHERE key = ?'),
        setMeta: this.db.prepare(
          `INSERT INTO meta (key, value) VALUES (?, ?)
           ON CONFLICT(key) DO UPDATE SET value = excluded.value`
        ),
        insertMessage: this.db.prepare(
          'INSERT OR IGNORE INTO messages (wa_id, body, ts) VALUES (?, ?, ?)'
        ),
        countMessages: this.db.prepare(
          'SELECT COUNT(*) AS total FROM messages'
        ),
        deleteOldest: this.db.prepare(
          `DELETE FROM messages
           WHERE id IN (SELECT id FROM messages ORDER BY id ASC LIMIT ?)`
        ),
        selectAll: this.db.prepare(
          `SELECT wa_id AS waId, body, ts
           FROM messages
           ORDER BY id ASC`
        ),
      }

      this.#verifyMetadata()
    } catch (error) {
      this.db.close()
      this.db = null
      this.statements = null
      throw error
    }
  }

  #verifyMetadata() {
    const existingGroupId = this.statements.getMeta.get('group_id')?.value
    if (existingGroupId === undefined) {
      if (this.count() > 0) {
        throw new Error(
          `Group database ${path.basename(this.dbPath)} has messages but no group metadata`
        )
      }
      this.statements.setMeta.run('group_id', this.groupId)
      this.statements.setMeta.run('schema_version', GROUP_SCHEMA_VERSION)
      return
    }

    if (existingGroupId !== this.groupId) {
      throw new Error(
        `Group database metadata mismatch for ${path.basename(this.dbPath)}`
      )
    }

    const version = this.statements.getMeta.get('schema_version')?.value
    if (version !== GROUP_SCHEMA_VERSION) {
      throw new Error(
        `Unsupported group database schema version for ${path.basename(this.dbPath)}: ${String(version)}`
      )
    }
  }

  count() {
    return Number(this.statements.countMessages.get().total)
  }

  addMessage(message) {
    const prepared = this.#prepareMessage(message)
    if (!prepared) return { inserted: false, pruned: 0 }

    const result = this.#insertPrepared([prepared])
    return { inserted: result.inserted > 0, pruned: result.pruned }
  }

  addMessages(messages) {
    if (!Array.isArray(messages)) {
      throw new TypeError('messages must be an array')
    }

    const prepared = []
    for (const message of messages) {
      const item = this.#prepareMessage(message)
      if (item) prepared.push(item)
    }

    return this.#insertPrepared(prepared)
  }

  #prepareMessage({ waId, body, ts }) {
    if (typeof waId !== 'string' || waId.length === 0) {
      throw new Error('waId is required')
    }
    if (typeof body !== 'string' || body.trim() === '') {
      return null
    }

    return {
      waId,
      body,
      ts: Number.isFinite(ts) ? Math.trunc(ts) : Math.floor(Date.now() / 1000),
    }
  }

  #insertPrepared(messages) {
    if (messages.length === 0) return { inserted: 0, pruned: 0 }

    return runInTransaction(this.db, () => {
      let inserted = 0
      for (const message of messages) {
        const result = this.statements.insertMessage.run(
          message.waId,
          message.body,
          message.ts
        )
        inserted += Number(result.changes)
      }

      if (inserted === 0) return { inserted: 0, pruned: 0 }

      const total = this.count()
      let pruned = 0
      if (total > this.maxMessages) {
        const deleteCount = Math.max(
          this.pruneBatchSize,
          total - this.maxMessages
        )
        this.statements.deleteOldest.run(deleteCount)
        pruned = deleteCount
      }

      return { inserted, pruned }
    })
  }

  loadMessages() {
    const total = this.count()
    if (total > this.maxMessages) {
      this.statements.deleteOldest.run(total - this.maxMessages)
    }

    return this.statements.selectAll
      .all()
      .map((row) => ({ waId: row.waId, body: row.body, ts: Number(row.ts) }))
  }

  close() {
    if (!this.db) return
    this.db.close()
    this.db = null
    this.statements = null
  }
}

export class Storage {
  constructor({
    dataDir,
    maxMessagesPerGroup,
    pruneBatchSize,
    defaultProbability = DEFAULT_PROBABILITY,
  }) {
    this.dataDir = dataDir
    this.groupsDir = path.join(dataDir, 'groups')
    this.registryPath = path.join(dataDir, 'registry.sqlite')
    this.maxMessagesPerGroup = maxMessagesPerGroup
    this.pruneBatchSize = Math.min(
      maxMessagesPerGroup,
      Math.max(1, pruneBatchSize)
    )
    this.defaultProbability = defaultProbability
    this.registry = null
    this.statements = null
    this.groupStores = new Map()
  }

  open() {
    mkdirSync(this.dataDir, { recursive: true, mode: 0o700 })
    mkdirSync(this.groupsDir, { recursive: true, mode: 0o700 })

    this.registry = openDatabase(this.registryPath)
    try {
      this.registry.exec(`
        CREATE TABLE IF NOT EXISTS groups (
          group_id TEXT PRIMARY KEY,
          file_key TEXT NOT NULL UNIQUE,
          enabled INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0, 1)),
          probability REAL NOT NULL CHECK (probability >= 0 AND probability <= 100),
          added_at INTEGER NOT NULL
        );
      `)

      const version = Number(
        this.registry.prepare('PRAGMA user_version').get().user_version
      )
      if (version !== 0 && version !== REGISTRY_SCHEMA_VERSION) {
        throw new Error(`Unsupported registry schema version: ${version}`)
      }
      if (version === 0) {
        this.registry.exec(`PRAGMA user_version = ${REGISTRY_SCHEMA_VERSION}`)
      }

      this.statements = {
        getGroup: this.registry.prepare(
          `SELECT group_id AS groupId, file_key AS fileKey, enabled,
                  probability, added_at AS addedAt
           FROM groups
           WHERE group_id = ?`
        ),
        listEnabledGroups: this.registry.prepare(
          `SELECT group_id AS groupId, file_key AS fileKey, enabled,
                  probability, added_at AS addedAt
           FROM groups
           WHERE enabled = 1
           ORDER BY added_at ASC`
        ),
        insertGroup: this.registry.prepare(
          `INSERT INTO groups (group_id, file_key, enabled, probability, added_at)
           VALUES (?, ?, 1, ?, ?)`
        ),
        setEnabled: this.registry.prepare(
          'UPDATE groups SET enabled = ? WHERE group_id = ?'
        ),
        setProbability: this.registry.prepare(
          'UPDATE groups SET probability = ? WHERE group_id = ?'
        ),
      }
    } catch (error) {
      this.registry.close()
      this.registry = null
      throw error
    }
  }

  close() {
    let firstError = null
    for (const [groupId, store] of this.groupStores) {
      try {
        store.close()
      } catch (error) {
        firstError ??= error
      }
      this.groupStores.delete(groupId)
    }

    if (this.registry) {
      try {
        this.registry.close()
      } catch (error) {
        firstError ??= error
      }
      this.registry = null
      this.statements = null
    }

    if (firstError) throw firstError
  }

  getGroup(groupId) {
    this.#assertOpen()
    return mapGroupRow(this.statements.getGroup.get(groupId))
  }

  listEnabledGroups() {
    this.#assertOpen()
    return this.statements.listEnabledGroups.all().map(mapGroupRow)
  }

  addGroup(groupId) {
    assertGroupId(groupId)
    this.#assertOpen()

    const existing = this.getGroup(groupId)
    if (existing) {
      if (existing.enabled) {
        return { status: 'already_enabled', group: existing }
      }
      this.statements.setEnabled.run(1, groupId)
      return {
        status: 'resumed',
        group: { ...existing, enabled: true },
      }
    }

    const fileKey = hashGroupId(groupId)
    const now = Date.now()
    this.statements.insertGroup.run(
      groupId,
      fileKey,
      this.defaultProbability,
      now
    )

    return {
      status: 'added',
      group: {
        groupId,
        fileKey,
        enabled: true,
        probability: this.defaultProbability,
        addedAt: now,
      },
    }
  }

  disableGroup(groupId) {
    this.#assertOpen()

    const existing = this.getGroup(groupId)
    if (!existing) return null

    const store = this.groupStores.get(groupId)
    if (store) {
      store.close()
      this.groupStores.delete(groupId)
    }

    if (!existing.enabled) {
      return { changed: false, group: existing }
    }

    this.statements.setEnabled.run(0, groupId)
    return {
      changed: true,
      group: { ...existing, enabled: false },
    }
  }

  setProbability(groupId, probability) {
    this.#assertOpen()
    if (!Number.isFinite(probability) || probability < 0 || probability > 100) {
      throw new RangeError('Probability must be between 0 and 100')
    }

    const result = this.statements.setProbability.run(probability, groupId)
    if (Number(result.changes) === 0) return null
    return this.getGroup(groupId)
  }

  appendMessage(groupId, message) {
    const group = this.#requireGroup(groupId)
    return this.#getGroupStore(group).addMessage(message)
  }

  appendMessages(groupId, messages) {
    const group = this.#requireGroup(groupId)
    return this.#getGroupStore(group).addMessages(messages)
  }

  loadMessages(groupId) {
    const group = this.#requireGroup(groupId)
    return this.#getGroupStore(group).loadMessages()
  }

  getMessageCount(groupId) {
    const group = this.getGroup(groupId)
    if (!group) return 0
    return this.#getGroupStore(group).count()
  }

  resetGroup(groupId) {
    this.#assertOpen()

    const group = this.getGroup(groupId)
    if (!group) return { existed: false, removed: 0, group: null }

    const dbPath = this.#groupDbPath(group.fileKey)
    let removed = 0
    const store = this.groupStores.get(groupId)
    if (store) {
      removed = store.count()
      store.close()
      this.groupStores.delete(groupId)
    } else if (existsSync(dbPath)) {
      const temporaryStore = this.#createGroupStore(group)
      try {
        removed = temporaryStore.count()
      } finally {
        temporaryStore.close()
      }
    }

    for (const suffix of ['', '-wal', '-shm']) {
      rmSync(`${dbPath}${suffix}`, { force: true })
    }

    return { existed: true, removed, group }
  }

  #assertOpen() {
    if (!this.registry || !this.statements) {
      throw new Error('Storage is not open')
    }
  }

  #requireGroup(groupId) {
    const group = this.getGroup(groupId)
    if (!group) {
      throw new Error(`Group is not registered: ${groupId}`)
    }
    return group
  }

  #groupDbPath(fileKey) {
    return path.join(this.groupsDir, `${fileKey}.sqlite`)
  }

  #createGroupStore(group) {
    return new GroupStore({
      dbPath: this.#groupDbPath(group.fileKey),
      groupId: group.groupId,
      maxMessages: this.maxMessagesPerGroup,
      pruneBatchSize: this.pruneBatchSize,
    })
  }

  #getGroupStore(group) {
    let store = this.groupStores.get(group.groupId)
    if (!store) {
      store = this.#createGroupStore(group)
      this.groupStores.set(group.groupId, store)
    }
    return store
  }
}
