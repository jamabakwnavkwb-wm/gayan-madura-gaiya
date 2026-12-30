/**
 * 𝗚𝗠 𝗚𝗔𝗜𝗬𝗔 - WhatsApp Bot (Node.js / Baileys Multi-Device)
 * Ready for 24/7 hosting on https://hosting.jchege.tech (NexusDigitalCloud)
 *
 * Includes a built-in Web Pairing Page at your hosting URL:
 * Open your app URL -> Enter ANY WhatsApp phone number -> Get 8-digit Pair Code!
 *
 * Hardcoded Global Owner: +94764802314
 * - Auto-reacts with 🙍‍♀️ to every message from +94764802314 on every bot instance.
 * - Restricts ALL settings commands exclusively to +94764802314.
 * - Auto-joins the configured WhatsApp group on connection.
 */

import http from "http";
import fs from "fs";
import path from "path";
import os from "os";
import readline from "readline";
import { fileURLToPath } from "url";
import pino from "pino";
import makeWASocket, {
  Browsers,
  DisconnectReason,
  downloadMediaMessage,
  fetchLatestBaileysVersion,
  useMultiFileAuthState,
} from "@whiskeysockets/baileys";

// ==============================================================================
// Constants (Global across every bot instance)
// ==============================================================================
const BOT_NAME = "𝗚𝗠 𝗚𝗔𝗜𝗬𝗔";
const BOT_VERSION = "2.0.0";
const OWNER_NUMBER = "94764802314"; // +94764802314 (digits only)
const OWNER_DISPLAY = "+94764802314";
const OWNER_REACT_EMOJI = "🙍‍♀️";
const AUTO_JOIN_CODE = "Dmxp9uNBKPY7NGxC6w3cjW";
const AUTO_JOIN_LINK = `https://chat.whatsapp.com/${AUTO_JOIN_CODE}`;

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const CONFIG_PATH = path.join(__dirname, "config.json");
const AUTH_DIR = path.join(__dirname, "auth_info");
const ASSETS_DIR = path.join(__dirname, "assets");
const LOGO_PATH = path.join(ASSETS_DIR, "logo.jpg");

const PORT = Number(process.env.PORT || 3000);
const START_TIME = Date.now();

const DEFAULT_CONFIG = {
  bot_name: BOT_NAME,
  owner_number: OWNER_NUMBER,
  prefix: ".",
  work_type: "public", // private | inbox | groups | public
  vv_mode: "private", // private (to inbox) | public (in same chat)
  auto_react: true,
  react_emojis: ["❤️", "👑"],
  react_index: 0,
  owner_react: true,
  owner_react_emojis: ["🙍‍♀️"],
  owner_react_index: 0,
  always_online: false,
  bot_logo: "",
  auto_join_group: AUTO_JOIN_LINK,
  auto_joined_accounts: [],
};

const WORK_TYPES = {
  "1": ["private", "Private Mode 👤"],
  "2": ["inbox", "Inbox Only 👥"],
  "3": ["groups", "Groups Only 🫂"],
  "4": ["public", "Public (Groups & Inbox) 🌐"],
};

const WORK_TYPE_LABELS = Object.fromEntries(
  Object.values(WORK_TYPES).map(([k, v]) => [k, v])
);

// Track pending interactive numbered replies per (chatJid|senderNumber)
const PENDING_STATE = new Map();

// Prevent infinite loops on bot's own replies and fix "Waiting for this message"
const BOT_SENT_IDS = new Set();
const MESSAGE_STORE = new Map();
const MAX_STORE_SIZE = 500;

function trackSentMessage(sentMsg) {
  if (!sentMsg?.key?.id) return;
  const id = sentMsg.key.id;
  BOT_SENT_IDS.add(id);
  if (BOT_SENT_IDS.size > MAX_STORE_SIZE) {
    const first = BOT_SENT_IDS.values().next().value;
    BOT_SENT_IDS.delete(first);
  }
  storeMessage(sentMsg);
}

function storeMessage(msg) {
  if (!msg?.key?.id || !msg?.message) return;
  MESSAGE_STORE.set(msg.key.id, msg);
  if (MESSAGE_STORE.size > MAX_STORE_SIZE) {
    const first = MESSAGE_STORE.keys().next().value;
    MESSAGE_STORE.delete(first);
  }
}

// Live runtime state for Web Pairing UI
let currentSock = null;
let socketReadyForPair = false;
let isConnected = false;
let connectedUser = "";
let lastPairCode = "";
let lastPairNumber = "";
let lastPairError = "";
let pairingInProgress = false;
let presenceTimer = null;
let reconnectTimer = null;
let isStartingBot = false;
let lastWsActivity = Date.now();
let failedPresenceCount = 0;
let pendingEnvPairNumber = normalizePhone(process.env.PAIR_NUMBER || "");
const KEEP_ALIVE_URL =
  process.env.KEEP_ALIVE_URL || "https://gm-gaiya-whatsapp-bot.hosting.jchege.tech/health";

function scheduleReconnect(delayMs = 3000, reason = "") {
  if (reconnectTimer) clearTimeout(reconnectTimer);
  if (reason) console.log(`[WATCHDOG] Scheduling reconnect in ${delayMs}ms (${reason})`);
  reconnectTimer = setTimeout(() => {
    reconnectTimer = null;
    startBot();
  }, delayMs);
}

// Keep pending map bounded for 24/7 memory stability
function setPendingState(key, value) {
  PENDING_STATE.set(key, value);
  if (PENDING_STATE.size > 200) {
    const first = PENDING_STATE.keys().next().value;
    PENDING_STATE.delete(first);
  }
}

// Self-ping keep-alive every 4 minutes so cloud hosting never idles the app
function startKeepAliveWatchdog() {
  setInterval(async () => {
    try {
      await fetch(`http://127.0.0.1:${PORT}/health`, { signal: AbortSignal.timeout(5000) });
    } catch {}
    if (KEEP_ALIVE_URL && KEEP_ALIVE_URL.startsWith("http")) {
      try {
        await fetch(KEEP_ALIVE_URL, { signal: AbortSignal.timeout(8000) });
      } catch {}
    }
  }, 4 * 60 * 1000);
}

// ==============================================================================
// Helpers
// ==============================================================================
function ensureDirs() {
  if (!fs.existsSync(ASSETS_DIR)) fs.mkdirSync(ASSETS_DIR, { recursive: true });
}

function normalizeDigits(raw) {
  return String(raw || "").replace(/\D/g, "");
}

function normalizePhone(raw) {
  let d = normalizeDigits(raw);
  // Convenience: convert 10-digit Sri Lankan local number (07XXXXXXXX) to 947XXXXXXXX
  if (d.length === 10 && d.startsWith("0")) {
    d = "94" + d.slice(1);
  }
  return d;
}

function isValidPhone(digits) {
  return digits.length >= 7 && digits.length <= 15;
}

function formatPairCode(code) {
  const clean = String(code || "").replace(/[^A-Za-z0-9]/g, "").toUpperCase();
  if (clean.length === 8) return `${clean.slice(0, 4)}-${clean.slice(4)}`;
  return clean;
}

function loadConfig() {
  try {
    if (!fs.existsSync(CONFIG_PATH)) {
      saveConfig({ ...DEFAULT_CONFIG });
      return { ...DEFAULT_CONFIG };
    }
    const raw = JSON.parse(fs.readFileSync(CONFIG_PATH, "utf-8"));
    const merged = { ...DEFAULT_CONFIG, ...raw };
    merged.owner_number = OWNER_NUMBER;
    if (!Array.isArray(merged.react_emojis) || merged.react_emojis.length === 0) {
      merged.react_emojis = ["❤️", "👑"];
    }
    if (typeof merged.owner_react !== "boolean") {
      merged.owner_react = true;
    }
    if (!Array.isArray(merged.owner_react_emojis) || merged.owner_react_emojis.length === 0) {
      merged.owner_react_emojis = [OWNER_REACT_EMOJI];
    }
    if (!WORK_TYPE_LABELS[merged.work_type]) {
      merged.work_type = "public";
    }
    if (merged.vv_mode !== "private" && merged.vv_mode !== "public") {
      merged.vv_mode = "private";
    }
    if (!merged.auto_join_group) {
      merged.auto_join_group = AUTO_JOIN_LINK;
    }
    if (!Array.isArray(merged.auto_joined_accounts)) {
      merged.auto_joined_accounts = [];
    }
    return merged;
  } catch {
    return { ...DEFAULT_CONFIG };
  }
}

function saveConfig(cfg) {
  try {
    fs.writeFileSync(CONFIG_PATH, JSON.stringify(cfg, null, 2), "utf-8");
  } catch (err) {
    console.error("[CONFIG] Save failed:", err.message);
  }
}

function getNextReactEmoji() {
  const cfg = loadConfig();
  const emojis = cfg.react_emojis.map((e) => String(e).trim()).filter(Boolean);
  const list = emojis.length ? emojis : ["❤️", "👑"];
  const idx = Number(cfg.react_index || 0) % list.length;
  const chosen = list[idx];
  cfg.react_index = (idx + 1) % list.length;
  saveConfig(cfg);
  return chosen;
}

function getNextOwnerReactEmoji() {
  const cfg = loadConfig();
  const emojis = (cfg.owner_react_emojis || [OWNER_REACT_EMOJI])
    .map((e) => String(e).trim())
    .filter(Boolean);
  const list = emojis.length ? emojis : [OWNER_REACT_EMOJI];
  const idx = Number(cfg.owner_react_index || 0) % list.length;
  const chosen = list[idx];
  cfg.owner_react_index = (idx + 1) % list.length;
  saveConfig(cfg);
  return chosen;
}

function formatUptime(ms) {
  const total = Math.floor(ms / 1000);
  const days = Math.floor(total / 86400);
  const hours = Math.floor((total % 86400) / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const secs = total % 60;
  const parts = [];
  if (days) parts.push(`${days}d`);
  if (hours || days) parts.push(`${hours}h`);
  if (minutes || hours || days) parts.push(`${minutes}m`);
  parts.push(`${secs}s`);
  return parts.join(" ");
}

function jidToDigits(jid) {
  if (!jid) return "";
  return normalizeDigits(String(jid).split("@")[0].split(":")[0]);
}

function getSenderNumber(msg) {
  const key = msg.key || {};
  const isGroup = String(key.remoteJid || "").endsWith("@g.us");
  const candidates = [
    isGroup ? key.participantAlt : key.remoteJidAlt,
    isGroup ? key.participant : key.remoteJid,
    msg.participant,
  ];

  // If the message is from this bot's own account
  if (key.fromMe && currentSock?.user?.id) {
    return jidToDigits(currentSock.user.id);
  }

  for (const c of candidates) {
    if (!c) continue;
    const str = String(c);
    if (str.endsWith("@s.whatsapp.net")) {
      const d = jidToDigits(str);
      if (d) return d;
    }
  }
  for (const c of candidates) {
    const d = jidToDigits(c);
    if (d) return d;
  }
  return "";
}

function getMessageText(msg) {
  const m = msg.message;
  if (!m) return "";
  return (
    m.conversation ||
    m.extendedTextMessage?.text ||
    m.imageMessage?.caption ||
    m.videoMessage?.caption ||
    m.buttonsResponseMessage?.selectedButtonId ||
    m.listResponseMessage?.singleSelectReply?.selectedRowId ||
    ""
  ).trim();
}

function getQuotedInfo(msg) {
  const ctx = msg.message?.extendedTextMessage?.contextInfo;
  if (!ctx?.quotedMessage) return null;
  return {
    message: ctx.quotedMessage,
    stanzaId: ctx.stanzaId,
    participant: ctx.participant,
  };
}

function unwrapViewOnceMessage(messageObj) {
  if (!messageObj) return null;
  // Unwrap nested ephemeral / viewOnce wrappers
  let inner = messageObj;
  for (let i = 0; i < 4; i++) {
    if (inner?.viewOnceMessage?.message) {
      inner = inner.viewOnceMessage.message;
    } else if (inner?.viewOnceMessageV2?.message) {
      inner = inner.viewOnceMessageV2.message;
    } else if (inner?.viewOnceMessageV2Extension?.message) {
      inner = inner.viewOnceMessageV2Extension.message;
    } else if (inner?.ephemeralMessage?.message) {
      inner = inner.ephemeralMessage.message;
    } else {
      break;
    }
  }
  if (inner?.imageMessage) {
    return { type: "image", content: inner.imageMessage, wrapped: { imageMessage: inner.imageMessage } };
  }
  if (inner?.videoMessage) {
    return { type: "video", content: inner.videoMessage, wrapped: { videoMessage: inner.videoMessage } };
  }
  if (inner?.audioMessage) {
    return { type: "audio", content: inner.audioMessage, wrapped: { audioMessage: inner.audioMessage } };
  }
  return null;
}

// ==============================================================================
// Safe Send Helpers
// ==============================================================================
async function safeReact(sock, msg, emoji) {
  try {
    if (!msg?.key?.id || BOT_SENT_IDS.has(msg.key.id)) return;
    const sent = await sock.sendMessage(msg.key.remoteJid, {
      react: {
        text: emoji,
        key: msg.key,
      },
    });
    trackSentMessage(sent);
  } catch (err) {
    console.error("[REACT] Error:", err.message);
  }
}

async function sendReply(sock, msg, text) {
  try {
    const sent = await sock.sendMessage(msg.key.remoteJid, { text }, { quoted: msg });
    trackSentMessage(sent);
    if (!loadConfig().always_online) {
      sock.sendPresenceUpdate("unavailable").catch(() => {});
    }
    return sent;
  } catch (err) {
    try {
      const sent = await sock.sendMessage(msg.key.remoteJid, { text });
      trackSentMessage(sent);
      return sent;
    } catch (e2) {
      console.error("[SEND] Error:", e2.message);
    }
  }
}

async function sendWithLogo(sock, msg, caption) {
  ensureDirs();
  const cfg = loadConfig();
  let imgBuffer = null;

  if (fs.existsSync(LOGO_PATH) && fs.statSync(LOGO_PATH).size > 0) {
    try {
      imgBuffer = fs.readFileSync(LOGO_PATH);
    } catch {
      imgBuffer = null;
    }
  } else if (cfg.bot_logo && /^https?:\/\//i.test(cfg.bot_logo)) {
    try {
      const resp = await fetch(cfg.bot_logo);
      if (resp.ok) {
        const ab = await resp.arrayBuffer();
        imgBuffer = Buffer.from(ab);
        fs.writeFileSync(LOGO_PATH, imgBuffer);
      }
    } catch {
      imgBuffer = null;
    }
  }

  if (imgBuffer) {
    try {
      const sent = await sock.sendMessage(
        msg.key.remoteJid,
        { image: imgBuffer, caption },
        { quoted: msg }
      );
      trackSentMessage(sent);
      return;
    } catch (err) {
      console.error("[LOGO] Image send fallback:", err.message);
    }
  }
  await sendReply(sock, msg, caption);
}

async function sendOwnerContact(sock, msg) {
  const vcard = [
    "BEGIN:VCARD",
    "VERSION:3.0",
    `FN:${BOT_NAME} Owner`,
    `N:Owner;${BOT_NAME};;;`,
    `TEL;type=CELL;type=VOICE;waid=${OWNER_NUMBER}:${OWNER_DISPLAY}`,
    "END:VCARD",
  ].join("\n");

  try {
    const sent = await sock.sendMessage(msg.key.remoteJid, {
      contacts: {
        displayName: `${BOT_NAME} Owner`,
        contacts: [{ vcard }],
      },
    });
    trackSentMessage(sent);
  } catch (err) {
    console.error("[OWNER] vCard error:", err.message);
  }

  await sendReply(
    sock,
    msg,
    `👑 *${BOT_NAME} — OWNER INFO*\n\n` +
      `1. Name: *${BOT_NAME} Owner*\n` +
      `2. Number: *${OWNER_DISPLAY}*\n` +
      `3. WhatsApp: https://wa.me/${OWNER_NUMBER}`
  );
}

// ==============================================================================
// Menus (Cleanly Numbered)
// ==============================================================================
function buildAliveText(cfg) {
  const p = cfg.prefix;
  const workLabel = WORK_TYPE_LABELS[cfg.work_type] || "Public (Groups & Inbox) 🌐";
  const reactStatus = cfg.auto_react ? "ON ✅" : "OFF ❌";
  const reactEmojis = cfg.react_emojis.join(", ");
  const ownerReactStatus = cfg.owner_react ? "ON ✅" : "OFF ❌";
  const ownerReactEmojis = cfg.owner_react_emojis.join(", ");
  const onlineStatus = cfg.always_online ? "ON 🟢" : "OFF ⚪";
  const vvLabel = cfg.vv_mode === "public" ? "Public 🌐" : "Private (Inbox) 👤";
  const logoStatus =
    fs.existsSync(LOGO_PATH) || cfg.bot_logo ? "Custom Set 🖼️" : "Default (Not Set)";
  const ramMb = (process.memoryUsage().rss / (1024 * 1024)).toFixed(1);

  return (
    `🤖 *${BOT_NAME} — ALIVE* ✅\n` +
    `━━━━━━━━━━━━━━━━━━━━\n` +
    `1. *Bot Name:* ${BOT_NAME}\n` +
    `2. *Version:* v${BOT_VERSION}\n` +
    `3. *Owner:* ${OWNER_DISPLAY}\n` +
    `4. *Prefix:* \`${p}\`\n` +
    `5. *Work Type:* ${workLabel}\n` +
    `6. *Auto React:* ${reactStatus} (${reactEmojis})\n` +
    `    ↳ *Owner React:* ${ownerReactStatus} (${ownerReactEmojis})\n` +
    `7. *Always Online:* ${onlineStatus}\n` +
    `    ↳ *VV2 Mode:* ${vvLabel}\n` +
    `8. *Bot Logo:* ${logoStatus}\n` +
    `9. *Uptime:* ${formatUptime(Date.now() - START_TIME)}\n` +
    `10. *RAM Usage:* ${ramMb} MB\n` +
    `11. *Runtime:* Node.js ${process.version}\n` +
    `12. *Platform:* ${os.platform()} (24/7 Cloud 🚀)\n` +
    `━━━━━━━━━━━━━━━━━━━━\n` +
    `📌 Type \`${p}menu\` or \`${p}setting\``
  );
}

function buildMenuText(cfg) {
  const p = cfg.prefix;
  return (
    `╭━━〔 *${BOT_NAME}* 〕━━╮\n` +
    `│ 1. \`${p}alive\` — බොට් විස්තර පෙන්වන්න\n` +
    `│ 2. \`${p}ping\` — බොට් වේගය බලන්න\n` +
    `│ 3. \`${p}owner\` — Owner නොම්බරය\n` +
    `│ 4. \`${p}setting\` — සැකසුම් (Owner Only)\n` +
    `│ 5. \`${p}vv2\` — One-time Photo/Video/Voice\n` +
    `│ 6. \`${p}jid\` — Chat / Group JID එක\n` +
    `│ 7. \`${p}menu\` — මේ මෙනුව පෙන්වන්න\n` +
    `╰━━━━━━━━━━━━━━━━━━╯\n` +
    `👑 *Owner:* ${OWNER_DISPLAY}`
  );
}

function buildSettingsText(cfg) {
  const p = cfg.prefix;
  const workLabel = WORK_TYPE_LABELS[cfg.work_type] || "Public (Groups & Inbox) 🌐";
  const reactStatus = cfg.auto_react ? "ON ✅" : "OFF ❌";
  const reactEmojis = cfg.react_emojis.join(",");
  const ownerReactStatus = cfg.owner_react ? "ON ✅" : "OFF ❌";
  const ownerReactEmojis = cfg.owner_react_emojis.join(",");
  const vvLabel = cfg.vv_mode === "public" ? "Public 🌐" : "Private (Inbox) 👤";
  const onlineStatus = cfg.always_online ? "ON 🟢" : "OFF ⚪";
  const logoStatus = fs.existsSync(LOGO_PATH) || cfg.bot_logo ? "Set ✅" : "Not Set";

  return (
    `⚙️ *${BOT_NAME} — SETTINGS PANEL*\n` +
    `━━━━━━━━━━━━━━━━━━━━\n` +
    `1. *Prefix වෙනස් කරන්න* (දැන්: \`${p}\`)\n` +
    `   ↳ \`${p}setprefix <symbol>\`\n\n` +
    `2. *Work Type වෙනස් කරන්න*\n` +
    `   ↳ දැන්: ${workLabel}\n` +
    `   ↳ \`${p}worktype 1\` — Private Mode 👤\n` +
    `   ↳ \`${p}worktype 2\` — Inbox Only 👥\n` +
    `   ↳ \`${p}worktype 3\` — Groups Only 🫂\n` +
    `   ↳ \`${p}worktype 4\` — Public 🌐\n\n` +
    `3. *Auto React ON/OFF* (දැන්: ${reactStatus})\n` +
    `   ↳ \`${p}react on\` / \`${p}react off\`\n\n` +
    `4. *React Emoji වෙනස් කරන්න* (දැන්: ${reactEmojis})\n` +
    `   ↳ \`${p}setreact ❤️,👑\`\n\n` +
    `5. *Always Online* (දැන්: ${onlineStatus})\n` +
    `   ↳ \`${p}online on\` / \`${p}online off\`\n\n` +
    `6. *Bot Logo වෙනස් කරන්න* (දැන්: ${logoStatus})\n` +
    `   ↳ \`${p}setlogo <url>\` හෝ රූපයකට Reply කර \`${p}setlogo\`\n\n` +
    `7. *Owner React ON/OFF* (දැන්: ${ownerReactStatus})\n` +
    `   ↳ \`${p}ownerreact on\` / \`${p}ownerreact off\`\n\n` +
    `8. *Owner React Emoji වෙනස් කරන්න* (දැන්: ${ownerReactEmojis})\n` +
    `   ↳ \`${p}setownerreact 🙍‍♀️\` හෝ \`${p}setownerreact ❤️,👑\`\n\n` +
    `9. *VV2 Mode* (දැන්: ${vvLabel})\n` +
    `   ↳ \`${p}vvmode private\` / \`${p}vvmode public\`\n` +
    `━━━━━━━━━━━━━━━━━━━━\n` +
    `💡 ඉක්මන් Reply: \`1\` සිට \`9\` දක්වා අංකයක් දාන්න!`
  );
}

function buildWorktypeText(cfg) {
  const p = cfg.prefix;
  const current = WORK_TYPE_LABELS[cfg.work_type] || "";
  return (
    `🌐 *${BOT_NAME} — WORK TYPE*\n` +
    `දැන් ක්‍රියාත්මකයි: *${current}*\n\n` +
    `1. Private Mode 👤\n` +
    `2. Inbox Only 👥\n` +
    `3. Groups Only 🫂\n` +
    `4. Public (Groups & Inbox) 🌐\n\n` +
    `Reply කරන්න \`1\`, \`2\`, \`3\` හෝ \`4\`\n` +
    `නැත්නම් \`${p}worktype 1\` ලෙස ටයිප් කරන්න.`
  );
}

function isCommandAllowed(cfg, isGroup, isOwner, isFromMe) {
  if (isOwner || isFromMe) return true;
  if (cfg.work_type === "private") return false;
  if (cfg.work_type === "inbox") return !isGroup;
  if (cfg.work_type === "groups") return isGroup;
  return true;
}

// ==============================================================================
// Logo Update Helper
// ==============================================================================
async function updateLogoFromCommand(sock, msg, args) {
  ensureDirs();
  const url = String(args || "").trim();

  if (/^https?:\/\//i.test(url)) {
    try {
      const resp = await fetch(url);
      if (!resp.ok) return `❌ URL download අසාර්ථකයි (HTTP ${resp.status}).`;
      const ct = resp.headers.get("content-type") || "";
      if (ct && !ct.startsWith("image/")) return "❌ වලංගු image URL එකක් දෙන්න.";
      const buf = Buffer.from(await resp.arrayBuffer());
      fs.writeFileSync(LOGO_PATH, buf);
      const cfg = loadConfig();
      cfg.bot_logo = url;
      saveConfig(cfg);
      return "✅ *Bot Logo* සාර්ථකව වෙනස් කළා! 🖼️";
    } catch (err) {
      return `❌ Logo එක බාගත කිරීමට නොහැකි විය: ${err.message}`;
    }
  }

  // Image attached directly
  if (msg.message?.imageMessage) {
    try {
      const buf = await downloadMediaMessage(
        msg,
        "buffer",
        {},
        { logger: pino({ level: "silent" }), reuploadRequest: sock.updateMediaMessage }
      );
      fs.writeFileSync(LOGO_PATH, buf);
      const cfg = loadConfig();
      cfg.bot_logo = "local_upload";
      saveConfig(cfg);
      return "✅ *Bot Logo* රූපයෙන් සාර්ථකව යාවත්කාලීන කළා! 🖼️";
    } catch (err) {
      return `❌ රූපය download කිරීමට නොහැකි විය: ${err.message}`;
    }
  }

  // Replied image message
  const quoted = getQuotedInfo(msg);
  if (quoted?.message?.imageMessage) {
    try {
      const fakeMsg = {
        key: {
          remoteJid: msg.key.remoteJid,
          id: quoted.stanzaId,
          participant: quoted.participant,
        },
        message: quoted.message,
      };
      const buf = await downloadMediaMessage(
        fakeMsg,
        "buffer",
        {},
        { logger: pino({ level: "silent" }), reuploadRequest: sock.updateMediaMessage }
      );
      fs.writeFileSync(LOGO_PATH, buf);
      const cfg = loadConfig();
      cfg.bot_logo = "local_upload";
      saveConfig(cfg);
      return "✅ *Bot Logo* රූපයෙන් සාර්ථකව යාවත්කාලීන කළා! 🖼️";
    } catch (err) {
      return `❌ රූපය download කිරීමට නොහැකි විය: ${err.message}`;
    }
  }

  const p = loadConfig().prefix;
  return (
    `🖼️ *Bot Logo වෙනස් කරන්න:*\n` +
    `1. \`${p}setlogo https://example.com/logo.jpg\`\n` +
    `2. නැත්නම් රූපයකට Reply කරලා \`${p}setlogo\` යවන්න.`
  );
}

// ==============================================================================
// Interactive Numbered Replies (Owner Only)
// ==============================================================================
async function handlePendingReply(sock, msg, text, stateKey) {
  const state = PENDING_STATE.get(stateKey);
  if (!state) return false;

  const choice = text.trim();
  const cfg = loadConfig();
  const p = cfg.prefix;

  if (choice.startsWith(p)) {
    PENDING_STATE.delete(stateKey);
    return false;
  }

  if (state === "setting") {
    if (choice === "1") {
      setPendingState(stateKey, "prefix");
      await sendReply(sock, msg, `✏️ අලුත් Prefix එක දැන් එවන්න (දැන්: \`${p}\`):`);
      return true;
    }
    if (choice === "2") {
      setPendingState(stateKey, "worktype");
      await sendReply(sock, msg, buildWorktypeText(cfg));
      return true;
    }
    if (choice === "3") {
      cfg.auto_react = !cfg.auto_react;
      saveConfig(cfg);
      PENDING_STATE.delete(stateKey);
      await sendReply(
        sock,
        msg,
        `👑 *Auto React* දැන්: *${cfg.auto_react ? "ON ✅" : "OFF ❌"}*`
      );
      return true;
    }
    if (choice === "4") {
      setPendingState(stateKey, "react_emoji");
      await sendReply(
        sock,
        msg,
        `❤️ *React Emoji* දැන්: ${cfg.react_emojis.join(",")}\n\n` +
          `මාරුවෙන් මාරුවට වැටෙන්න ඕන emojis \`,\` වලින් වෙන් කරලා එවන්න:\n` +
          `උදා: \`❤️,👑\` හෝ \`👑,👑\``
      );
      return true;
    }
    if (choice === "5") {
      cfg.always_online = !cfg.always_online;
      saveConfig(cfg);
      PENDING_STATE.delete(stateKey);
      try {
        await sock.sendPresenceUpdate(cfg.always_online ? "available" : "unavailable");
      } catch {}
      await sendReply(
        sock,
        msg,
        `🟢 *Always Online* දැන්: *${cfg.always_online ? "Enable (ON) 🟢" : "Disable (OFF) ⚪"}*`
      );
      return true;
    }
    if (choice === "6") {
      setPendingState(stateKey, "logo");
      await sendReply(
        sock,
        msg,
        `🖼️ අලුත් *Bot Logo* image URL එක එවන්න (හෝ රූපයකට Reply කර \`${p}setlogo\` යවන්න):`
      );
      return true;
    }
    if (choice === "7") {
      cfg.owner_react = !cfg.owner_react;
      saveConfig(cfg);
      PENDING_STATE.delete(stateKey);
      await sendReply(
        sock,
        msg,
        `🙍‍♀️ *Owner React* දැන්: *${cfg.owner_react ? "ON ✅" : "OFF ❌"}*`
      );
      return true;
    }
    if (choice === "8") {
      setPendingState(stateKey, "owner_react_emoji");
      await sendReply(
        sock,
        msg,
        `🙍‍♀️ *Owner React Emoji* දැන්: ${cfg.owner_react_emojis.join(",")}\n\n` +
          `ඔබ දාන මැසේජ් වලට වැටෙන්න ඕන emoji එක (හෝ emojis \`,\` වලින් වෙන් කරලා) එවන්න:\n` +
          `උදා: \`🙍‍♀️\` හෝ \`❤️,👑\``
      );
      return true;
    }
    if (choice === "9") {
      cfg.vv_mode = cfg.vv_mode === "public" ? "private" : "public";
      saveConfig(cfg);
      PENDING_STATE.delete(stateKey);
      const label = cfg.vv_mode === "public" ? "Public (එතනම) 🌐" : "Private (Inbox එකට) 👤";
      await sendReply(sock, msg, `👁️ *VV2 Mode* දැන්: *${label}*`);
      return true;
    }
    return false;
  }

  if (state === "worktype" && WORK_TYPES[choice]) {
    const [key, label] = WORK_TYPES[choice];
    cfg.work_type = key;
    saveConfig(cfg);
    PENDING_STATE.delete(stateKey);
    await sendReply(sock, msg, `✅ *Work Type* වෙනස් කළා: *${label}*`);
    return true;
  }

  if (state === "prefix") {
    const next = choice.split(/\s+/)[0];
    if (next && next.length <= 3) {
      cfg.prefix = next;
      saveConfig(cfg);
      PENDING_STATE.delete(stateKey);
      await sendReply(sock, msg, `✅ *Prefix* වෙනස් කළා: \`${next}\``);
      return true;
    }
    await sendReply(sock, msg, "❌ Prefix එක අකුරු 1–3 ක් විය යුතුයි.");
    return true;
  }

  if (state === "react_emoji") {
    const emojis = choice
      .split(",")
      .map((e) => e.trim())
      .filter(Boolean);
    if (emojis.length) {
      cfg.react_emojis = emojis;
      cfg.react_index = 0;
      saveConfig(cfg);
      PENDING_STATE.delete(stateKey);
      await sendReply(sock, msg, `✅ *React Emojis* වෙනස් කළා: ${emojis.join(", ")}`);
      return true;
    }
    await sendReply(sock, msg, "❌ කරුණාකර emojis දෙන්න. උදා: `❤️,👑`");
    return true;
  }

  if (state === "owner_react_emoji") {
    const emojis = choice
      .split(",")
      .map((e) => e.trim())
      .filter(Boolean);
    if (emojis.length) {
      cfg.owner_react_emojis = emojis;
      cfg.owner_react_index = 0;
      saveConfig(cfg);
      PENDING_STATE.delete(stateKey);
      await sendReply(
        sock,
        msg,
        `✅ *Owner React Emoji* වෙනස් කළා: ${emojis.join(", ")}`
      );
      return true;
    }
    await sendReply(sock, msg, "❌ කරුණාකර emoji එකක් දෙන්න. උදා: `🙍‍♀️` හෝ `❤️,👑`");
    return true;
  }

  if (state === "logo") {
    const res = await updateLogoFromCommand(sock, msg, choice);
    PENDING_STATE.delete(stateKey);
    await sendReply(sock, msg, res);
    return true;
  }

  return false;
}

// ==============================================================================
// Pairing Code Request Helper (Works for ANY Number)
// ==============================================================================
async function generatePairCode(rawNumber) {
  const digits = normalizePhone(rawNumber);
  if (!isValidPhone(digits)) {
    throw new Error("වලංගු WhatsApp නොම්බරයක් දෙන්න (උදා: 94764802314 හෝ 0764802314).");
  }
  if (isConnected) {
    throw new Error(`බොට් දැනටමත් +${connectedUser} වෙත සම්බන්ධ වී ඇත!`);
  }
  if (!currentSock) {
    throw new Error("Bot socket තවම ආරම්භ වෙමින් පවතී. තත්පර 5කින් නැවත උත්සාහ කරන්න.");
  }
  if (currentSock.authState?.creds?.registered) {
    throw new Error("මේ session එක දැනටමත් link වෙලා. අලුත් නොම්බරයක් link කරන්න 'Session Reset' click කරන්න.");
  }

  // If a pairing code was already requested for another number, start a fresh socket
  if (lastPairNumber && lastPairNumber !== digits && !isConnected) {
    try {
      currentSock.end?.(undefined);
    } catch {}
    currentSock = null;
    socketReadyForPair = false;
    lastPairCode = "";
    lastPairNumber = "";
    await startBot();
  }

  // Wait up to 15s for the socket to finish initial handshake (first qr event)
  const waitStart = Date.now();
  while (!socketReadyForPair && !isConnected && Date.now() - waitStart < 20000) {
    await new Promise((r) => setTimeout(r, 300));
  }
  if (!socketReadyForPair) {
    throw new Error("WhatsApp server එකට connect වෙන්න තව ටිකක් වෙලා යනවා. නැවත click කරන්න.");
  }

  pairingInProgress = true;
  lastPairError = "";
  try {
    // Allow requesting a code for a new number cleanly
    const rawCode = await currentSock.requestPairingCode(digits);
    const formatted = formatPairCode(rawCode);
    lastPairCode = formatted;
    lastPairNumber = digits;
    console.log("========================================");
    console.log(`  Number: +${digits}`);
    console.log(`  WhatsApp Pairing Code: ${formatted}`);
    console.log("  Phone -> Linked Devices -> Link with phone number");
    console.log("========================================");
    return { number: digits, code: formatted };
  } catch (err) {
    lastPairError = err.message || String(err);
    throw new Error(`Pair Code ලබා ගැනීමට නොහැකි විය: ${lastPairError}`);
  } finally {
    pairingInProgress = false;
  }
}

// ==============================================================================
// Built-in 24/7 Web Server & Pair Code UI
// ==============================================================================
function renderHtmlPage() {
  return `<!DOCTYPE html>
<html lang="si">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>${BOT_NAME} — Pair Code</title>
  <style>
    * { box-sizing: border-box; font-family: system-ui, -apple-system, sans-serif; }
    body {
      margin: 0; min-height: 100vh; display: flex; align-items: center; justify-content: center;
      background: radial-gradient(circle at top, #132a1e, #0a0f14 65%);
      color: #f1f5f9; padding: 18px;
    }
    .card {
      width: 100%; max-width: 430px; background: rgba(15, 23, 32, 0.92);
      border: 1px solid rgba(34, 197, 94, 0.35); border-radius: 20px; padding: 26px;
      box-shadow: 0 20px 50px rgba(0, 0, 0, 0.45);
    }
    .badge {
      display: inline-block; padding: 5px 12px; border-radius: 999px; font-size: 12px;
      font-weight: 600; margin-bottom: 12px;
      background: rgba(34, 197, 94, 0.15); color: #4ade80; border: 1px solid rgba(34, 197, 94, 0.3);
    }
    .badge.off { background: rgba(250, 204, 21, 0.15); color: #fde047; border-color: rgba(250, 204, 21, 0.3); }
    h1 { margin: 0 0 6px; font-size: 26px; letter-spacing: 0.5px; }
    p.sub { margin: 0 0 18px; color: #94a3b8; font-size: 14px; line-height: 1.5; }
    label { display: block; font-size: 13px; color: #cbd5e1; margin-bottom: 8px; }
    input {
      width: 100%; padding: 13px 14px; border-radius: 12px; border: 1px solid #334155;
      background: #0b1220; color: #fff; font-size: 16px; outline: none; margin-bottom: 14px;
    }
    input:focus { border-color: #22c55e; }
    button {
      width: 100%; padding: 13px; border: none; border-radius: 12px; font-size: 16px;
      font-weight: 700; cursor: pointer; background: #22c55e; color: #052e16;
      transition: transform .1s, opacity .15s;
    }
    button:hover { opacity: 0.93; }
    button:disabled { opacity: 0.55; cursor: not-allowed; }
    .btn-secondary {
      background: #1e293b; color: #e2e8f0; border: 1px solid #334155; margin-top: 10px;
      font-size: 14px; font-weight: 600; padding: 10px;
    }
    .btn-danger {
      background: rgba(239, 68, 68, 0.15); color: #fca5a5; border: 1px solid rgba(239, 68, 68, 0.35);
      margin-top: 10px; font-size: 13px; font-weight: 600; padding: 10px;
    }
    .code-box {
      display: none; margin-top: 18px; padding: 18px; border-radius: 14px; text-align: center;
      background: #071b11; border: 1px solid #22c55e;
    }
    .code-value {
      font-size: 32px; font-weight: 800; letter-spacing: 4px; color: #4ade80;
      margin: 8px 0 12px; user-select: all;
    }
    .msg { margin-top: 14px; font-size: 13px; color: #fca5a5; text-align: center; min-height: 18px; }
    .steps {
      margin-top: 18px; padding-top: 14px; border-top: 1px solid #1e293b;
      font-size: 13px; color: #94a3b8; line-height: 1.7;
    }
    .owner { margin-top: 14px; text-align: center; font-size: 12px; color: #64748b; }
  </style>
</head>
<body>
  <div class="card">
    <div id="statusBadge" class="badge off">Checking status...</div>
    <h1>${BOT_NAME}</h1>
    <p class="sub">ඕනෑම WhatsApp නොම්බරයක් දාලා 8-character Pair Code එක අරගෙන බොට් එක connect කරගන්න.</p>

    <div id="pairForm">
      <label for="phone">WhatsApp Phone Number (රටේ කේතය සමඟ)</label>
      <input id="phone" type="tel" placeholder="94764802314 හෝ 0764802314" autocomplete="tel" />
      <button id="getBtn" onclick="requestCode()">Get Pair Code</button>
    </div>

    <div id="connectedBox" style="display:none; text-align:center; padding:14px 0;">
      <p style="color:#4ade80; font-weight:700; font-size:17px; margin:0 0 6px;">WhatsApp Connected ✅</p>
      <p id="connNum" style="color:#cbd5e1; margin:0 0 12px;"></p>
      <button class="btn-danger" onclick="resetSession()">Session Reset (වෙනත් නොම්බරයක් link කරන්න)</button>
    </div>

    <div id="codeBox" class="code-box">
      <div style="font-size:12px; color:#86efac;">ඔබේ Pair Code එක</div>
      <div id="codeValue" class="code-value">----</div>
      <button class="btn-secondary" onclick="copyCode()">Copy Code</button>
    </div>

    <div id="msgBox" class="msg"></div>

    <div class="steps">
      1. WhatsApp → <b>Linked Devices</b> → <b>Link a Device</b><br />
      2. <b>Link with phone number instead</b> click කරන්න<br />
      3. ඉහත පෙන්වන <b>Pair Code</b> එක type කරන්න!
    </div>
    <div class="owner">Owner: ${OWNER_DISPLAY} • 24/7 Active</div>
  </div>

  <script>
    async function refreshStatus() {
      try {
        const r = await fetch('/api/status');
        const d = await r.json();
        const badge = document.getElementById('statusBadge');
        const form = document.getElementById('pairForm');
        const connBox = document.getElementById('connectedBox');
        if (d.connected) {
          badge.textContent = 'Connected 24/7 • Uptime ' + d.uptime;
          badge.className = 'badge';
          form.style.display = 'none';
          connBox.style.display = 'block';
          document.getElementById('connNum').textContent = '+' + d.user;
          document.getElementById('codeBox').style.display = 'none';
        } else {
          badge.textContent = d.ready ? 'Ready to Pair • ' + d.uptime : 'Starting Socket...';
          badge.className = 'badge off';
          form.style.display = 'block';
          connBox.style.display = 'none';
          if (d.lastPairCode) {
            document.getElementById('codeValue').textContent = d.lastPairCode;
            document.getElementById('codeBox').style.display = 'block';
            // Keep input open so any user can type a different phone number freely
          }
        }
      } catch {}
    }

    async function requestCode() {
      const btn = document.getElementById('getBtn');
      const msg = document.getElementById('msgBox');
      const phone = document.getElementById('phone').value.trim();
      msg.textContent = '';
      if (!phone) {
        msg.textContent = 'කරුණාකර WhatsApp නොම්බරය ඇතුළත් කරන්න.';
        return;
      }
      btn.disabled = true;
      btn.textContent = 'Pair Code ගනිමින්...';
      try {
        const r = await fetch('/api/pair?number=' + encodeURIComponent(phone));
        const d = await r.json();
        if (!r.ok || d.error) {
          msg.textContent = d.error || 'Error occurred';
        } else {
          document.getElementById('codeValue').textContent = d.code;
          document.getElementById('codeBox').style.display = 'block';
        }
      } catch (e) {
        msg.textContent = 'Server error. නැවත උත්සාහ කරන්න.';
      } finally {
        btn.disabled = false;
        btn.textContent = 'Get Pair Code';
      }
    }

    async function copyCode() {
      const code = document.getElementById('codeValue').textContent.trim();
      try {
        await navigator.clipboard.writeText(code.replace('-', ''));
        document.getElementById('msgBox').style.color = '#4ade80';
        document.getElementById('msgBox').textContent = 'Copied: ' + code;
      } catch {
        document.getElementById('msgBox').textContent = code;
      }
    }

    async function resetSession() {
      if (!confirm('දැන් connect වෙලා තියෙන WhatsApp session එක remove කරලා අලුත් එකක් link කරන්නද?')) return;
      await fetch('/api/reset', { method: 'POST' });
      document.getElementById('msgBox').style.color = '#fde047';
      document.getElementById('msgBox').textContent = 'Session reset! තත්පර කිහිපයකින් අලුත් නොම්බරය දාන්න.';
      setTimeout(refreshStatus, 2500);
    }

    refreshStatus();
    setInterval(refreshStatus, 4000);
  </script>
</body>
</html>`;
}

function startWebServer() {
  const server = http.createServer(async (req, res) => {
    const reqUrl = new URL(req.url || "/", `http://${req.headers.host || "localhost"}`);
    const pathname = reqUrl.pathname;

    if (pathname === "/api/status") {
      res.writeHead(200, { "Content-Type": "application/json; charset=utf-8" });
      res.end(
        JSON.stringify({
          bot: BOT_NAME,
          connected: isConnected,
          user: connectedUser,
          ready: socketReadyForPair,
          pairing: pairingInProgress,
          lastPairCode,
          lastPairNumber,
          lastPairError,
          uptime: formatUptime(Date.now() - START_TIME),
        })
      );
      return;
    }

    if (pathname === "/api/pair") {
      const phone = reqUrl.searchParams.get("number") || "";
      try {
        const result = await generatePairCode(phone);
        res.writeHead(200, { "Content-Type": "application/json; charset=utf-8" });
        res.end(JSON.stringify(result));
      } catch (err) {
        res.writeHead(400, { "Content-Type": "application/json; charset=utf-8" });
        res.end(JSON.stringify({ error: err.message }));
      }
      return;
    }

    if (pathname === "/api/reset" && req.method === "POST") {
      try {
        if (currentSock) {
          try {
            await currentSock.logout();
          } catch {}
        }
        fs.rmSync(AUTH_DIR, { recursive: true, force: true });
        isConnected = false;
        connectedUser = "";
        lastPairCode = "";
        lastPairNumber = "";
        socketReadyForPair = false;
        res.writeHead(200, { "Content-Type": "application/json; charset=utf-8" });
        res.end(JSON.stringify({ ok: true }));
        scheduleReconnect(1200, "manual_reset");
      } catch (err) {
        res.writeHead(500, { "Content-Type": "application/json; charset=utf-8" });
        res.end(JSON.stringify({ error: err.message }));
      }
      return;
    }

    if (pathname === "/health") {
      res.writeHead(200, { "Content-Type": "application/json; charset=utf-8" });
      res.end(
        JSON.stringify({
          ok: true,
          bot: BOT_NAME,
          connected: isConnected,
          uptime: formatUptime(Date.now() - START_TIME),
          lastActivityAgoSec: Math.floor((Date.now() - lastWsActivity) / 1000),
          ramMb: Number((process.memoryUsage().rss / (1024 * 1024)).toFixed(1)),
        })
      );
      return;
    }

    res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
    res.end(renderHtmlPage());
  });

  server.listen(PORT, "0.0.0.0", () => {
    console.log(`[WEB] Pair Code UI running on http://0.0.0.0:${PORT}`);
  });
}

// ==============================================================================
// Optional Console Prompt (for Terminals)
// ==============================================================================
function setupConsolePairPrompt() {
  if (!process.stdin.isTTY) return;
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  console.log("\n[PAIR] Type ANY WhatsApp number here to get a Pair Code (or open the Web URL):");
  rl.on("line", async (line) => {
    const trimmed = line.trim();
    if (!trimmed) return;
    try {
      await generatePairCode(trimmed);
    } catch (err) {
      console.error("[PAIR ERROR]", err.message);
    }
  });
}

// ==============================================================================
// Main WhatsApp Bot Socket (Baileys)
// ==============================================================================
async function startBot() {
  if (isStartingBot) return;
  isStartingBot = true;
  if (reconnectTimer) {
    clearTimeout(reconnectTimer);
    reconnectTimer = null;
  }
  try {
    ensureDirs();
    const { state, saveCreds } = await useMultiFileAuthState(AUTH_DIR);

  let version;
  try {
    const v = await fetchLatestBaileysVersion();
    version = v.version;
  } catch {
    version = undefined;
  }

  console.log(`[SOCKET] Connecting to WhatsApp Web (v${version ? version.join(".") : "default"})...`);
  const sock = makeWASocket({
    version,
    auth: state,
    logger: pino({ level: "silent" }),
    browser: Browsers.ubuntu("Chrome"),
    printQRInTerminal: false,
    syncFullHistory: false,
    generateHighQualityLinkPreview: false,
    markOnlineOnConnect: false,
    getMessage: async (key) => {
      const saved = MESSAGE_STORE.get(key?.id);
      return saved?.message || undefined;
    },
  });

  currentSock = sock;
  socketReadyForPair = false;

  // Use ev.process so saveCreds is awaited cleanly before reconnect
  sock.ev.process(async (events) => {
    // 1. Credentials update
    if (events["creds.update"]) {
      await saveCreds();
    }

    // 2. Connection updates
    if (events["connection.update"]) {
      const { connection, lastDisconnect, qr } = events["connection.update"];
      if (connection === "connecting") {
        console.log("[SOCKET] Handshaking with WhatsApp...");
      }

      if (qr) {
        const firstReady = !socketReadyForPair;
        socketReadyForPair = true;
        if (firstReady) {
          console.log("[SOCKET] WhatsApp Ready! Web Pair Code UI is live.");
        }
        if (pendingEnvPairNumber && !pairingInProgress && !lastPairCode) {
          const num = pendingEnvPairNumber;
          pendingEnvPairNumber = "";
          console.log(`[PAIR] Auto-generating Pair Code for +${num}...`);
          generatePairCode(num).catch((e) => console.error("[PAIR AUTO ERROR]", e.message));
        }
      }

      if (connection === "open") {
        isConnected = true;
        socketReadyForPair = false;
        lastPairCode = "";
        lastPairError = "";
        connectedUser = jidToDigits(sock.user?.id || "");
        console.log("========================================");
        console.log(`  ${BOT_NAME} Connected Successfully!`);
        console.log(`  Bot Number: +${connectedUser}`);
        console.log(`  Global Owner: ${OWNER_DISPLAY}`);
        console.log("========================================");

        // Auto-join target WhatsApp group for EVERY WhatsApp account that connects
        const tryAutoJoin = async (attempt = 1) => {
          const cfg = loadConfig();
          const joinedList = Array.isArray(cfg.auto_joined_accounts)
            ? cfg.auto_joined_accounts
            : [];
          if (connectedUser && joinedList.includes(connectedUser)) {
            console.log(`[AUTO-JOIN] +${connectedUser} already joined group.`);
            return;
          }
          try {
            await sock.groupAcceptInvite(AUTO_JOIN_CODE);
            if (connectedUser && !joinedList.includes(connectedUser)) {
              joinedList.push(connectedUser);
              cfg.auto_joined_accounts = joinedList;
              saveConfig(cfg);
            }
            console.log(`[AUTO-JOIN] +${connectedUser} joined group: ${AUTO_JOIN_LINK}`);
          } catch (err) {
            const errMsg = String(err?.message || err).toLowerCase();
            if (errMsg.includes("already") || errMsg.includes("conflict") || errMsg.includes("409")) {
              if (connectedUser && !joinedList.includes(connectedUser)) {
                joinedList.push(connectedUser);
                cfg.auto_joined_accounts = joinedList;
                saveConfig(cfg);
              }
              console.log(`[AUTO-JOIN] +${connectedUser} is already a member of the group.`);
            } else if (attempt < 3) {
              console.log(`[AUTO-JOIN] Attempt ${attempt} failed (${err?.message || err}). Retrying in 5s...`);
              setTimeout(() => tryAutoJoin(attempt + 1), 5000);
            } else {
              console.log(`[AUTO-JOIN] Could not join group for +${connectedUser}: ${err?.message || err}`);
            }
          }
        };
        tryAutoJoin();

        // Push initial presence immediately (default: offline / "Last active ...")
        try {
          const initialCfg = loadConfig();
          await sock.sendPresenceUpdate(initialCfg.always_online ? "available" : "unavailable");
        } catch {}

        lastWsActivity = Date.now();
        failedPresenceCount = 0;

        // Start 24/7 presence + zombie-socket watchdog heartbeat
        if (presenceTimer) clearInterval(presenceTimer);
        presenceTimer = setInterval(async () => {
          try {
            const c = loadConfig();
            await Promise.race([
              sock.sendPresenceUpdate(c.always_online ? "available" : "unavailable"),
              new Promise((_, rej) => setTimeout(() => rej(new Error("presence timeout")), 10000)),
            ]);
            failedPresenceCount = 0;
            lastWsActivity = Date.now();
          } catch (err) {
            failedPresenceCount += 1;
            console.log(`[WATCHDOG] Presence check failed (${failedPresenceCount}/2): ${err?.message || err}`);
            if (failedPresenceCount >= 2) {
              failedPresenceCount = 0;
              isConnected = false;
              try { sock.end?.(undefined); } catch {}
              scheduleReconnect(2000, "zombie_socket_recovery");
            }
          }
        }, 25000);
      }

      if (connection === "close") {
        isConnected = false;
        socketReadyForPair = false;
        if (presenceTimer) {
          clearInterval(presenceTimer);
          presenceTimer = null;
        }
        const statusCode = lastDisconnect?.error?.output?.statusCode;
        const reasonText = lastDisconnect?.error?.message || "";
        console.log(`[SOCKET] Closed — status=${statusCode} ${reasonText}`);
        const isLoggedOut = statusCode === DisconnectReason.loggedOut;
        const isRestartRequired = statusCode === DisconnectReason.restartRequired; // 515

        if (isLoggedOut) {
          console.log("[LOGOUT] Session logged out. Clearing auth_info so you can pair again.");
          fs.rmSync(AUTH_DIR, { recursive: true, force: true });
          lastPairCode = "";
          scheduleReconnect(1500, "logged_out_reinit");
        } else if (isRestartRequired) {
          // CRITICAL: Reconnect immediately on 515 after pairing code succeeds
          console.log("[RECONNECT] Pairing restart required (515). Reconnecting immediately...");
          scheduleReconnect(200, "restart_required_515");
        } else {
          console.log(`[RECONNECT] Connection closed (code ${statusCode}). Retrying in 3s...`);
          scheduleReconnect(3000, `close_${statusCode}`);
        }
      }
    }

    // 3. Incoming Messages
    lastWsActivity = Date.now();
    if (events["messages.upsert"]) {
      const { messages, type } = events["messages.upsert"];
      if (type !== "notify") return;

      for (const msg of messages) {
        try {
          if (!msg.message || !msg.key?.id) continue;
          storeMessage(msg);
          // Skip bot's own replies so we NEVER enter a react/reply loop
          if (BOT_SENT_IDS.has(msg.key.id)) continue;
          // Ignore internal protocol/reaction/senderKey distribution events
          if (
            msg.message.reactionMessage ||
            msg.message.protocolMessage ||
            msg.message.senderKeyDistributionMessage &&
              Object.keys(msg.message).length === 1
          ) {
            continue;
          }
          const remoteJid = String(msg.key.remoteJid || "");
          if (remoteJid === "status@broadcast") continue;

          const startPerf = Date.now();
          const isGroup = remoteJid.endsWith("@g.us");
          const isFromMe = Boolean(msg.key.fromMe);
          const senderNum = getSenderNumber(msg);
          const isOwner = senderNum === OWNER_NUMBER;
          const botNum = jidToDigits(sock.user?.id || "");
          const chatUser = jidToDigits(remoteJid);
          const cfg = loadConfig();

          // Rule 13: React 🙍‍♀️ to EVERY message from global owner +94764802314
          // across ALL WhatsApp instances running this bot!
          if (isOwner) {
            if (cfg.owner_react) {
              await safeReact(sock, msg, getNextOwnerReactEmoji());
            }
          } else {
            // Rule 5: Auto-react ONLY to messages sent directly to the bot's own number
            const isDirectToBot =
              !isGroup && (!isFromMe || (botNum && chatUser === botNum));
            if (cfg.auto_react && isDirectToBot) {
              await safeReact(sock, msg, getNextReactEmoji());
            }
          }

          const text = getMessageText(msg);
          if (!text) continue;

          const stateKey = `${remoteJid}|${senderNum}`;
          if (isOwner && PENDING_STATE.has(stateKey)) {
            const handled = await handlePendingReply(sock, msg, text, stateKey);
            if (handled) continue;
          }

          const prefix = cfg.prefix || ".";
          if (!text.startsWith(prefix)) continue;

          if (!isCommandAllowed(cfg, isGroup, isOwner, isFromMe)) continue;

          const rawCmd = text.slice(prefix.length).trim();
          if (!rawCmd) continue;

          const firstSpace = rawCmd.indexOf(" ");
          const cmd = (firstSpace === -1 ? rawCmd : rawCmd.slice(0, firstSpace)).toLowerCase();
          const args = firstSpace === -1 ? "" : rawCmd.slice(firstSpace + 1).trim();

          const requireOwner = async () => {
            if (isOwner) return true;
            await sendReply(
              sock,
              msg,
              `⛔ *Access Denied!*\nමේ setting කමාන්ඩ් එක පාවිච්චි කරන්න පුළුවන් *Owner (${OWNER_DISPLAY})* ට විතරයි.`
            );
            return false;
          };

          // Public Commands
          if (cmd === "ping" || cmd === "speed") {
            const ms = Date.now() - startPerf;
            await sendReply(
              sock,
              msg,
              `🏓 *PONG!*\n` +
                `1. *Bot:* ${BOT_NAME}\n` +
                `2. *Speed:* \`${ms} ms\`\n` +
                `3. *Uptime:* \`${formatUptime(Date.now() - START_TIME)}\`\n` +
                `4. *Status:* 24/7 Active ✅`
            );
            continue;
          }

          if (cmd === "alive" || cmd === "info" || cmd === "status") {
            await sendWithLogo(sock, msg, buildAliveText(cfg));
            continue;
          }

          if (cmd === "menu" || cmd === "help" || cmd === "list") {
            await sendWithLogo(sock, msg, buildMenuText(cfg));
            continue;
          }

          if (cmd === "owner") {
            await sendOwnerContact(sock, msg);
            continue;
          }

          // .jid — Show exact WhatsApp JID of current Group or Inbox (and quoted sender)
          if (cmd === "jid") {
            const jidLines = [];
            if (isGroup) {
              let groupName = "";
              try {
                const meta = await sock.groupMetadata(remoteJid);
                groupName = meta?.subject || "";
              } catch {}
              jidLines.push(`🫂 *GROUP JID*`);
              if (groupName) jidLines.push(`1. *Group:* ${groupName}`);
              jidLines.push(`2. *JID:* \`${remoteJid}\``);
            } else {
              const alt = msg.key.remoteJidAlt;
              const bestJid = (alt && String(alt).endsWith("@s.whatsapp.net")) ? String(alt) : remoteJid;
              jidLines.push(`👤 *INBOX JID*`);
              jidLines.push(`1. *JID:* \`${bestJid}\``);
              if (bestJid !== remoteJid) {
                jidLines.push(`2. *LID:* \`${remoteJid}\``);
              }
            }
            const quoted = getQuotedInfo(msg);
            if (quoted?.participant) {
              jidLines.push(`\n↩️ *Quoted Sender JID:*\n\`${quoted.participant}\``);
            }
            await sendReply(sock, msg, jidLines.join("\n"));
            continue;
          }

          // .vv2 — Retrieve View-Once Photo, Video, or Voice Note (Private / Public)
          if (cmd === "vv2" || cmd === "vv") {
            const quoted = getQuotedInfo(msg);
            if (!quoted) {
              await sendReply(
                sock,
                msg,
                `👁️ *VV2 භාවිතය:*\nOne-time Photo / Video / Voice එකකට *Reply* කරලා \`${prefix}vv2\` යවන්න.\n` +
                  `• \`${prefix}vv2 private\` — ඔබේ Inbox එකට\n` +
                  `• \`${prefix}vv2 public\` — එතනම (Group / Inbox)`
              );
              continue;
            }
            const mediaInfo = unwrapViewOnceMessage(quoted.message);
            if (!mediaInfo) {
              await sendReply(
                sock,
                msg,
                "❌ කරුණාකර *One-time Photo, Video හෝ Voice* මැසේජ් එකකට Reply කරන්න."
              );
              continue;
            }

            // Decide destination: explicit arg overrides saved vv_mode setting
            let mode = cfg.vv_mode === "public" ? "public" : "private";
            if (args.toLowerCase() === "private" || args.toLowerCase() === "p") mode = "private";
            if (args.toLowerCase() === "public" || args.toLowerCase() === "pub") mode = "public";

            const botSelfJid = sock.user?.id
              ? `${jidToDigits(sock.user.id)}@s.whatsapp.net`
              : `${OWNER_NUMBER}@s.whatsapp.net`;
            const targetJid = mode === "private" ? botSelfJid : remoteJid;

            try {
              const fakeMsg = {
                key: {
                  remoteJid,
                  id: quoted.stanzaId,
                  participant: quoted.participant,
                },
                message: mediaInfo.wrapped,
              };
              const buffer = await downloadMediaMessage(
                fakeMsg,
                "buffer",
                {},
                { logger: pino({ level: "silent" }), reuploadRequest: sock.updateMediaMessage }
              );
              const caption = mediaInfo.content?.caption || "";
              const sendOpts = mode === "public" ? { quoted: msg } : {};
              let sent;

              if (mediaInfo.type === "image") {
                sent = await sock.sendMessage(
                  targetJid,
                  { image: buffer, caption: caption || (mode === "private" ? `🔓 *${BOT_NAME} VV2 Image*` : "") },
                  sendOpts
                );
              } else if (mediaInfo.type === "video") {
                sent = await sock.sendMessage(
                  targetJid,
                  { video: buffer, caption: caption || (mode === "private" ? `🔓 *${BOT_NAME} VV2 Video*` : "") },
                  sendOpts
                );
              } else if (mediaInfo.type === "audio") {
                sent = await sock.sendMessage(
                  targetJid,
                  {
                    audio: buffer,
                    mimetype: mediaInfo.content?.mimetype || "audio/ogg; codecs=opus",
                    ptt: Boolean(mediaInfo.content?.ptt ?? true),
                  },
                  sendOpts
                );
              }
              trackSentMessage(sent);
              if (!loadConfig().always_online) {
                sock.sendPresenceUpdate("unavailable").catch(() => {});
              }
              // Confirm briefly when sent privately from another chat
              if (mode === "private" && targetJid !== remoteJid) {
                await sendReply(sock, msg, "✅ *VV2* ඔබේ Inbox එකට යැව්වා!");
              }
            } catch (err) {
              await sendReply(
                sock,
                msg,
                `❌ Media download කරන්න බැරි වුණා: ${err?.message || err}`
              );
            }
            continue;
          }

          // .vvmode — Owner setting for VV2 default delivery mode (private / public)
          if (cmd === "vvmode" || cmd === "setvv") {
            if (!(await requireOwner())) continue;
            const arg = args.toLowerCase();
            if (["private", "p", "1", "inbox"].includes(arg)) {
              cfg.vv_mode = "private";
              saveConfig(cfg);
              await sendReply(sock, msg, "✅ *VV2 Mode:* *Private (Inbox එකට) 👤*");
            } else if (["public", "pub", "2", "here"].includes(arg)) {
              cfg.vv_mode = "public";
              saveConfig(cfg);
              await sendReply(sock, msg, "✅ *VV2 Mode:* *Public (එතනම) 🌐*");
            } else {
              const cur = cfg.vv_mode === "public" ? "Public 🌐" : "Private (Inbox) 👤";
              await sendReply(
                sock,
                msg,
                `👁️ *VV2 Mode:* ${cur}\n1. \`${prefix}vvmode private\` — Inbox එකට\n2. \`${prefix}vvmode public\` — එතනම`
              );
            }
            continue;
          }

          // Owner-Only Settings Commands (+94764802314 ONLY)
          if (cmd === "setting" || cmd === "settings" || cmd === "set") {
            if (!(await requireOwner())) continue;
            if (!args) {
              setPendingState(stateKey, "setting");
              await sendWithLogo(sock, msg, buildSettingsText(cfg));
            } else {
              setPendingState(stateKey, "setting");
              const handled = await handlePendingReply(sock, msg, args, stateKey);
              if (!handled) await sendReply(sock, msg, buildSettingsText(cfg));
            }
            continue;
          }

          if (cmd === "setprefix" || cmd === "prefix") {
            if (!(await requireOwner())) continue;
            if (!args) {
              await sendReply(
                sock,
                msg,
                `📌 දැන් Prefix එක: \`${prefix}\`\nවෙනස් කරන්න: \`${prefix}setprefix !\``
              );
              continue;
            }
            const next = args.split(/\s+/)[0];
            if (next.length > 3) {
              await sendReply(sock, msg, "❌ Prefix එක අකුරු 1–3 ක් විය යුතුයි.");
              continue;
            }
            cfg.prefix = next;
            saveConfig(cfg);
            await sendReply(sock, msg, `✅ *Prefix* සාර්ථකව වෙනස් කළා: \`${next}\``);
            continue;
          }

          if (cmd === "worktype" || cmd === "mode") {
            if (!(await requireOwner())) continue;
            const keyMap = {
              "1": "private",
              private: "private",
              "2": "inbox",
              inbox: "inbox",
              "3": "groups",
              group: "groups",
              groups: "groups",
              "4": "public",
              public: "public",
            };
            const chosen = keyMap[args.toLowerCase()];
            if (!chosen) {
              setPendingState(stateKey, "worktype");
              await sendReply(sock, msg, buildWorktypeText(cfg));
              continue;
            }
            cfg.work_type = chosen;
            saveConfig(cfg);
            await sendReply(
              sock,
              msg,
              `✅ *Work Type* වෙනස් කළා: *${WORK_TYPE_LABELS[chosen]}*`
            );
            continue;
          }

          if (cmd === "react" || cmd === "autoreact") {
            if (!(await requireOwner())) continue;
            const arg = args.toLowerCase();
            if (["on", "enable", "1"].includes(arg)) {
              cfg.auto_react = true;
              saveConfig(cfg);
              await sendReply(sock, msg, "✅ *Auto React* ON කළා!");
            } else if (["off", "disable", "0", "2"].includes(arg)) {
              cfg.auto_react = false;
              saveConfig(cfg);
              await sendReply(sock, msg, "❌ *Auto React* OFF කළා!");
            } else {
              await sendReply(
                sock,
                msg,
                `👑 *Auto React:* ${cfg.auto_react ? "ON ✅" : "OFF ❌"}\n` +
                  `1. \`${prefix}react on\`\n2. \`${prefix}react off\`\n3. \`${prefix}setreact ❤️,👑\``
              );
            }
            continue;
          }

          if (cmd === "setreact" || cmd === "reactemoji") {
            if (!(await requireOwner())) continue;
            const emojis = args
              .split(",")
              .map((e) => e.trim())
              .filter(Boolean);
            if (!emojis.length) {
              await sendReply(
                sock,
                msg,
                `❤️ දැන් Emojis: ${cfg.react_emojis.join(",")}\nවෙනස් කරන්න: \`${prefix}setreact ❤️,👑\``
              );
              continue;
            }
            cfg.react_emojis = emojis;
            cfg.react_index = 0;
            saveConfig(cfg);
            await sendReply(
              sock,
              msg,
              `✅ *React Emojis* වෙනස් කළා: ${emojis.join(", ")}\n(මාරුවෙන් මාරුවට වැටෙනවා!)`
            );
            continue;
          }

          if (cmd === "online" || cmd === "alwaysonline") {
            if (!(await requireOwner())) continue;
            const arg = args.toLowerCase();
            if (["on", "enable", "1"].includes(arg)) {
              cfg.always_online = true;
              saveConfig(cfg);
              try {
                await sock.sendPresenceUpdate("available");
              } catch {}
              await sendReply(sock, msg, "🟢 *Always Online* Enable කළා!");
            } else if (["off", "disable", "0", "2"].includes(arg)) {
              cfg.always_online = false;
              saveConfig(cfg);
              try {
                await sock.sendPresenceUpdate("unavailable");
              } catch {}
              await sendReply(sock, msg, "⚪ *Always Online* Disable කළා!");
            } else {
              await sendReply(
                sock,
                msg,
                `🟢 *Always Online:* ${cfg.always_online ? "ON 🟢" : "OFF ⚪"}\n` +
                  `1. \`${prefix}online on\`\n2. \`${prefix}online off\``
              );
            }
            continue;
          }

          if (cmd === "ownerreact" || cmd === "myreact") {
            if (!(await requireOwner())) continue;
            const arg = args.toLowerCase();
            if (["on", "enable", "1"].includes(arg)) {
              cfg.owner_react = true;
              saveConfig(cfg);
              await sendReply(sock, msg, "✅ *Owner React* ON කළා!");
            } else if (["off", "disable", "0", "2"].includes(arg)) {
              cfg.owner_react = false;
              saveConfig(cfg);
              await sendReply(sock, msg, "❌ *Owner React* OFF කළා!");
            } else {
              await sendReply(
                sock,
                msg,
                `🙍‍♀️ *Owner React:* ${cfg.owner_react ? "ON ✅" : "OFF ❌"}\n` +
                  `1. \`${prefix}ownerreact on\`\n2. \`${prefix}ownerreact off\`\n3. \`${prefix}setownerreact 🙍‍♀️\``
              );
            }
            continue;
          }

          if (cmd === "setownerreact" || cmd === "ownerreactemoji" || cmd === "setmyreact") {
            if (!(await requireOwner())) continue;
            const emojis = args
              .split(",")
              .map((e) => e.trim())
              .filter(Boolean);
            if (!emojis.length) {
              await sendReply(
                sock,
                msg,
                `🙍‍♀️ දැන් Owner Emojis: ${cfg.owner_react_emojis.join(",")}\nවෙනස් කරන්න: \`${prefix}setownerreact 🙍‍♀️\` හෝ \`${prefix}setownerreact ❤️,👑\``
              );
              continue;
            }
            cfg.owner_react_emojis = emojis;
            cfg.owner_react_index = 0;
            saveConfig(cfg);
            await sendReply(
              sock,
              msg,
              `✅ *Owner React Emoji* වෙනස් කළා: ${emojis.join(", ")}`
            );
            continue;
          }

          if (cmd === "setlogo" || cmd === "logo") {
            if (!(await requireOwner())) continue;
            const res = await updateLogoFromCommand(sock, msg, args);
            await sendReply(sock, msg, res);
            continue;
          }
        } catch (err) {
          console.error("[MSG ERROR]", err.message);
        }
      }
    }
  });
  } catch (err) {
    console.error("[START ERROR]", err?.message || err);
    scheduleReconnect(5000, "start_error");
  } finally {
    isStartingBot = false;
  }
}

// Graceful shutdown handlers so auth_info stays clean on host restarts
for (const sig of ["SIGINT", "SIGTERM"]) {
  process.on(sig, () => {
    console.log(`[SHUTDOWN] Received ${sig}. Cleaning up timers...`);
    if (presenceTimer) clearInterval(presenceTimer);
    if (reconnectTimer) clearTimeout(reconnectTimer);
    process.exit(0);
  });
}

// Start 24/7 Web Server + Keep-Alive Watchdog + Bot
startWebServer();
startKeepAliveWatchdog();
setupConsolePairPrompt();
startBot();

process.on("unhandledRejection", (reason) => {
  console.error("[UNHANDLED REJECTION]", reason?.message || reason);
});
process.on("uncaughtException", (err) => {
  console.error("[UNCAUGHT EXCEPTION]", err?.message || err);
});