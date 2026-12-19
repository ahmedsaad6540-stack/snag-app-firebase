import makeWASocket, {
  DisconnectReason,
  useMultiFileAuthState,
  fetchLatestBaileysVersion,
  downloadMediaMessage,
} from "@whiskeysockets/baileys"
import QRCode from "qrcode"
import pino from "pino"
import path from "node:path"
import fs from "node:fs"

const AUTH_DIR = path.resolve(process.env.AUTH_DIR || "./auth_info")
const MIN_DELAY_MS = Math.max(2500, Number(process.env.WA_SEND_MIN_DELAY_MS || 4500))

function extractPhoneFromJid(jid) {
  if (!jid) return ""
  return String(jid).split("@")[0].split(":")[0].replace(/\D/g, "")
}

export function extractMessageDetails(msg) {
  const m = msg?.message
  if (!m) return null

  const unwrapped =
    m.ephemeralMessage?.message ||
    m.viewOnceMessage?.message ||
    m.viewOnceMessageV2?.message ||
    m.documentWithCaptionMessage?.message ||
    m

  let text = ""
  let mediaType = "text"
  let mediaMimeType = null
  let contextInfo = null

  if (unwrapped.conversation) {
    text = unwrapped.conversation
  } else if (unwrapped.extendedTextMessage) {
    text = unwrapped.extendedTextMessage.text || ""
    contextInfo = unwrapped.extendedTextMessage.contextInfo || null
  } else if (unwrapped.imageMessage) {
    text = unwrapped.imageMessage.caption || ""
    mediaType = "image"
    mediaMimeType = unwrapped.imageMessage.mimetype || "image/jpeg"
    contextInfo = unwrapped.imageMessage.contextInfo || null
  } else if (unwrapped.videoMessage) {
    text = unwrapped.videoMessage.caption || ""
    mediaType = "video"
    mediaMimeType = unwrapped.videoMessage.mimetype || "video/mp4"
    contextInfo = unwrapped.videoMessage.contextInfo || null
  } else if (unwrapped.audioMessage) {
    text = ""
    mediaType = "audio"
    mediaMimeType = unwrapped.audioMessage.mimetype || "audio/ogg; codecs=opus"
    contextInfo = unwrapped.audioMessage.contextInfo || null
  } else if (unwrapped.documentMessage) {
    text = unwrapped.documentMessage.caption || unwrapped.documentMessage.fileName || ""
    mediaType = "document"
    mediaMimeType = unwrapped.documentMessage.mimetype || "application/octet-stream"
    contextInfo = unwrapped.documentMessage.contextInfo || null
  } else {
    return null
  }

  const quotedId = contextInfo?.stanzaId || null
  const quotedMsg = contextInfo?.quotedMessage || null
  let quotedText = ""
  if (quotedMsg) {
    quotedText =
      quotedMsg.conversation ||
      quotedMsg.extendedTextMessage?.text ||
      quotedMsg.imageMessage?.caption ||
      quotedMsg.videoMessage?.caption ||
      ""
  }

  const mentionedJids = Array.isArray(contextInfo?.mentionedJid) ? contextInfo.mentionedJid : []
  const mentionedPhones = mentionedJids.map(extractPhoneFromJid).filter(Boolean)

  const senderJid = msg.key?.participant || msg.key?.remoteJid || ""
  const senderPhone = extractPhoneFromJid(senderJid)

  return {
    messageId: msg.key?.id || "",
    groupId: msg.key?.remoteJid || "",
    fromMe: Boolean(msg.key?.fromMe),
    senderJid,
    senderPhone,
    pushName: msg.pushName || "",
    text: String(text || "").trim(),
    mediaType,
    mediaMimeType,
    quotedId,
    quotedText: String(quotedText || "").trim(),
    mentionedJids,
    mentionedPhones,
    timestampMs: Number(msg.messageTimestamp || 0) * 1000 || Date.now(),
  }
}

export class WhatsAppClient {
  constructor({ logger, onStatus, onGroupsDiscovered, onGroupMessage }) {
    this.logger = logger || pino({ level: process.env.LOG_LEVEL || "info" })
    this.onStatus = onStatus || (() => {})
    this.onGroupsDiscovered = onGroupsDiscovered || (() => {})
    this.onGroupMessage = onGroupMessage || (() => {})
    this.sock = null
    this.connected = false
    this.sendQueue = []
    this.sending = false
    this.lastSendAt = 0
    this.reconnectTimer = null
    this.stopping = false
  }

  async start() {
    this.stopping = false
    fs.mkdirSync(AUTH_DIR, { recursive: true })
    const { state, saveCreds } = await useMultiFileAuthState(AUTH_DIR)
    const { version } = await fetchLatestBaileysVersion()

    await this.onStatus({
      state: "connecting",
      connected: false,
      message: "جاري الاتصال بخادم واتساب...",
    })

    const sock = makeWASocket({
      version,
      auth: state,
      logger: this.logger.child({ module: "baileys" }),
      printQRInTerminal: true,
      markOnlineOnConnect: false,
      syncFullHistory: false,
      generateHighQualityLinkPreview: false,
    })

    this.sock = sock

    sock.ev.on("creds.update", saveCreds)

    sock.ev.on("connection.update", async (update) => {
      const { connection, lastDisconnect, qr } = update

      if (qr) {
        try {
          const qrDataUrl = await QRCode.toDataURL(qr, { width: 320, margin: 2 })
          await this.onStatus({
            state: "qr",
            connected: false,
            qrDataUrl,
            qrUpdatedAt: Date.now(),
            message: "امسح رمز QR من تطبيق واتساب للرقم المخصص",
          })
        } catch (err) {
          this.logger.error({ err }, "Failed to render QR data URL")
        }
      }

      if (connection === "open") {
        this.connected = true
        const myPhone = extractPhoneFromJid(sock.user?.id)
        const myName = sock.user?.name || ""
        this.logger.info({ myPhone, myName }, "WhatsApp connected")
        await this.onStatus({
          state: "connected",
          connected: true,
          qrDataUrl: null,
          phone: myPhone,
          displayName: myName,
          connectedAt: Date.now(),
          message: "متصل وجاهز لمتابعة الجروبات",
        })
        await this.refreshGroups().catch((err) => this.logger.warn({ err }, "Initial group sync failed"))
      }

      if (connection === "close") {
        this.connected = false
        const statusCode = lastDisconnect?.error?.output?.statusCode
        const loggedOut = statusCode === DisconnectReason.loggedOut
        this.logger.warn({ statusCode, loggedOut }, "WhatsApp connection closed")

        await this.onStatus({
          state: loggedOut ? "logged_out" : "disconnected",
          connected: false,
          message: loggedOut
            ? "تم تسجيل الخروج من الرقم المخصص — يرجى إعادة الربط ومسح QR جديد"
            : "انقطع الاتصال مؤقتاً — جاري إعادة المحاولة تلقائياً...",
        })

        if (!this.stopping && !loggedOut) {
          clearTimeout(this.reconnectTimer)
          this.reconnectTimer = setTimeout(() => {
            this.start().catch((err) => this.logger.error({ err }, "Reconnect failed"))
          }, 6000)
        }
      }
    })

    sock.ev.on("messages.upsert", async (upsert) => {
      if (upsert.type !== "notify") return
      for (const msg of upsert.messages || []) {
        const jid = msg?.key?.remoteJid || ""
        if (!jid.endsWith("@g.us")) continue // Operational groups only!
        if (msg.key?.fromMe) continue // Ignore bot's own outgoing reminders
        const details = extractMessageDetails(msg)
        if (!details) continue

        let mediaBuffer = null
        if (
          (details.mediaType === "image" || details.mediaType === "audio") &&
          (process.env.OPENAI_API_KEY || process.env.GEMINI_API_KEY)
        ) {
          try {
            mediaBuffer = await downloadMediaMessage(
              msg,
              "buffer",
              {},
              { logger: this.logger, reuploadRequest: sock.updateMediaMessage }
            )
          } catch (err) {
            this.logger.warn({ err: err.message }, "Media download skipped")
          }
        }

        try {
          await this.onGroupMessage({ ...details, mediaBuffer })
        } catch (err) {
          this.logger.error({ err, messageId: details.messageId }, "Failed handling group message")
        }
      }
    })
  }

  async refreshGroups() {
    if (!this.sock || !this.connected) return []
    const participating = await this.sock.groupFetchAllParticipating()
    const list = Object.values(participating || {}).map((g) => ({
      groupId: g.id,
      name: g.subject || g.id,
      participantCount: Array.isArray(g.participants) ? g.participants.length : 0,
      participants: (g.participants || []).map((p) => ({
        jid: p.id,
        phone: extractPhoneFromJid(p.id),
        isAdmin: Boolean(p.admin),
      })),
    }))
    await this.onGroupsDiscovered(list)
    return list
  }

  /**
   * Queue outgoing group messages with anti-spam rate limiting + jitter
   */
  sendGroupMessage(groupId, text, mentions = []) {
    return new Promise((resolve, reject) => {
      this.sendQueue.push({ groupId, text, mentions, resolve, reject })
      this._drainQueue()
    })
  }

  async _drainQueue() {
    if (this.sending) return
    this.sending = true
    try {
      while (this.sendQueue.length > 0) {
        const job = this.sendQueue.shift()
        if (!this.sock || !this.connected) {
          job.reject(new Error("WhatsApp is not connected"))
          continue
        }
        const elapsed = Date.now() - this.lastSendAt
        const jitter = Math.floor(Math.random() * 1800)
        const waitMs = Math.max(0, MIN_DELAY_MS - elapsed) + (this.lastSendAt > 0 ? jitter : 0)
        if (waitMs > 0) {
          await new Promise((r) => setTimeout(r, waitMs))
        }
        try {
          const payload = { text: job.text }
          if (Array.isArray(job.mentions) && job.mentions.length > 0) {
            payload.mentions = job.mentions
          }
          const sent = await this.sock.sendMessage(job.groupId, payload)
          this.lastSendAt = Date.now()
          job.resolve(sent)
        } catch (err) {
          job.reject(err)
        }
      }
    } finally {
      this.sending = false
    }
  }

  async resetAuthAndRelink() {
    this.stopping = true
    clearTimeout(this.reconnectTimer)
    try {
      await this.sock?.logout?.()
    } catch {
      // Ignore logout error if already disconnected
    }
    try {
      this.sock?.end?.()
    } catch {
      // Ignore
    }
    this.connected = false
    try {
      fs.rmSync(AUTH_DIR, { recursive: true, force: true })
    } catch {
      // Ignore
    }
    await this.onStatus({
      state: "relinking",
      connected: false,
      qrDataUrl: null,
      message: "جاري توليد رمز QR جديد...",
    })
    await this.start()
  }
}
