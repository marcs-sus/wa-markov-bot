import { existsSync } from 'node:fs'
import qrcode from 'qrcode-terminal'
import wwebjs from 'whatsapp-web.js'
import { MarkovBot } from './src/bot.js'
import { loadConfig } from './src/config.js'
import { Storage } from './src/storage.js'

const { Client, LocalAuth } = wwebjs

process.umask(0o077)

const config = loadConfig()

if (config.executablePath && !existsSync(config.executablePath)) {
  console.error(`Chromium executable not found: ${config.executablePath}`)
  process.exit(1)
}

const storage = new Storage(config)
storage.open()

const puppeteerOptions = {
  args: ['--no-sandbox', '--disable-setuid-sandbox', '--disable-dev-shm-usage'],
}
if (config.executablePath) {
  puppeteerOptions.executablePath = config.executablePath
}

const client = new Client({
  authStrategy: new LocalAuth({ dataPath: config.authDir }),
  webVersionCache: { type: 'local', path: config.webCacheDir },
  puppeteer: puppeteerOptions,
})

const bot = new MarkovBot({
  client,
  storage,
  config,
  logger: console,
})
const loadedGroups = bot.loadGroups()
bot.bind()

let shuttingDown = false

async function shutdown(code = 0) {
  if (shuttingDown) return
  shuttingDown = true
  console.log('Shutting down...')

  try {
    await client.destroy()
  } catch (error) {
    console.error('Failed to stop the WhatsApp client:', error)
  }

  try {
    storage.close()
  } catch (error) {
    console.error('Failed to close storage:', error)
  }

  process.exit(code)
}

process.once('SIGINT', () => {
  void shutdown(0)
})
process.once('SIGTERM', () => {
  void shutdown(0)
})

client.on('qr', (qr) => {
  console.log('Scan this QR code with WhatsApp (Linked devices):')
  qrcode.generate(qr, { small: true })
})

client.on('ready', () => {
  console.log(
    `WhatsApp client is ready. Loaded ${loadedGroups} enabled group(s).`
  )
})

client.on('auth_failure', (message) => {
  console.error(`WhatsApp authentication failed: ${message}`)
  void shutdown(1)
})

client.on('disconnected', (reason) => {
  console.warn(`WhatsApp client disconnected: ${reason}`)
  void shutdown(1)
})

client.initialize().catch((error) => {
  console.error('Failed to initialize the WhatsApp client:', error)
  void shutdown(1)
})
