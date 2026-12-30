"""
𝗚𝗠 𝗚𝗔𝗜𝗬𝗔 - Python WhatsApp Bot (Neonize / Whatsmeow Multi-Device)
Ready for 24/7 hosting on https://hosting.jchege.tech

Hardcoded Global Owner: +94764802314
- Auto-reacts with 🙍‍♀️ to every message from +94764802314 on every bot instance.
- Restricts ALL settings commands exclusively to +94764802314.
- Auto-joins the configured WhatsApp group on connection.
"""

import json
import os
import platform
import re
import signal
import sys
import threading
import time
from pathlib import Path
from typing import Dict, List, Optional, Tuple

import psutil
import requests
from neonize.client import NewClient
from neonize.events import ConnectedEv, MessageEv
from neonize.proto.waE2E.WAWebProtobufsE2E_pb2 import ContactMessage, Message
from neonize.utils.enum import Presence
from neonize.utils.message import extract_text

from keep_alive import start_keep_alive

# ==============================================================================
# Constants (Global across every bot instance)
# ==============================================================================
BOT_NAME = "𝗚𝗠 𝗚𝗔𝗜𝗬𝗔"
BOT_VERSION = "1.0.0"
OWNER_NUMBER = "94764802314"  # +94764802314 (digits only)
OWNER_DISPLAY = "+94764802314"
OWNER_REACT_EMOJI = "🙍‍♀️"
AUTO_JOIN_LINK = "https://chat.whatsapp.com/Dmxp9uNBKPY7NGxC6w3cjW"

BASE_DIR = Path(__file__).resolve().parent
CONFIG_PATH = BASE_DIR / "config.json"
ASSETS_DIR = BASE_DIR / "assets"
LOGO_PATH = ASSETS_DIR / "logo.jpg"
SESSION_DB = str(BASE_DIR / "gm_gaiya_session.sqlite3")

START_TIME = time.time()
CONFIG_LOCK = threading.Lock()
REACT_LOCK = threading.Lock()

# Track pending interactive menu reply state per (chat_jid, sender_number)
# Values: "setting", "worktype", "prefix", "react_emoji", "logo"
PENDING_STATE: Dict[Tuple[str, str], str] = {}

DEFAULT_CONFIG = {
    "bot_name": BOT_NAME,
    "owner_number": OWNER_NUMBER,
    "prefix": ".",
    "work_type": "public",  # private | inbox | groups | public
    "auto_react": True,
    "react_emojis": ["❤️", "👑"],
    "react_index": 0,
    "always_online": True,
    "bot_logo": "",
    "auto_join_group": AUTO_JOIN_LINK,
    "auto_join_done": False,
}

WORK_TYPES = {
    "1": ("private", "Private Mode 👤"),
    "2": ("inbox", "Inbox Only 👥"),
    "3": ("groups", "Groups Only 🫂"),
    "4": ("public", "Public (Groups & Inbox) 🌐"),
}

WORK_TYPE_LABELS = {v[0]: v[1] for v in WORK_TYPES.values()}


# ==============================================================================
# Configuration Helpers
# ==============================================================================
def load_config() -> dict:
    with CONFIG_LOCK:
        if not CONFIG_PATH.exists():
            save_config_unlocked(DEFAULT_CONFIG.copy())
            return DEFAULT_CONFIG.copy()
        try:
            data = json.loads(CONFIG_PATH.read_text(encoding="utf-8"))
        except Exception:
            data = {}
        merged = DEFAULT_CONFIG.copy()
        merged.update(data)
        # Always enforce global owner number & bot name defaults
        merged["owner_number"] = OWNER_NUMBER
        if not merged.get("react_emojis") or not isinstance(merged["react_emojis"], list):
            merged["react_emojis"] = ["❤️", "👑"]
        if merged.get("work_type") not in WORK_TYPE_LABELS:
            merged["work_type"] = "public"
        if not merged.get("auto_join_group"):
            merged["auto_join_group"] = AUTO_JOIN_LINK
        return merged


def save_config_unlocked(cfg: dict) -> None:
    CONFIG_PATH.write_text(
        json.dumps(cfg, ensure_ascii=False, indent=2),
        encoding="utf-8",
    )


def save_config(cfg: dict) -> None:
    with CONFIG_LOCK:
        save_config_unlocked(cfg)


def get_next_react_emoji() -> str:
    """Alternate smoothly between the configured emojis (e.g. ❤️, 👑)."""
    with REACT_LOCK:
        cfg = load_config()
        emojis: List[str] = [e.strip() for e in cfg.get("react_emojis", []) if e.strip()]
        if not emojis:
            emojis = ["❤️", "👑"]
        idx = int(cfg.get("react_index", 0)) % len(emojis)
        chosen = emojis[idx]
        cfg["react_index"] = (idx + 1) % len(emojis)
        save_config(cfg)
        return chosen


def format_uptime(seconds: float) -> str:
    total = int(seconds)
    days, rem = divmod(total, 86400)
    hours, rem = divmod(rem, 3600)
    minutes, secs = divmod(rem, 60)
    parts = []
    if days:
        parts.append(f"{days}d")
    if hours or days:
        parts.append(f"{hours}h")
    if minutes or hours or days:
        parts.append(f"{minutes}m")
    parts.append(f"{secs}s")
    return " ".join(parts)


# ==============================================================================
# JID / Phone Number Helpers
# ==============================================================================
def normalize_digits(raw: str) -> str:
    return re.sub(r"\D", "", str(raw or ""))


def get_jid_user(jid) -> str:
    if jid is None:
        return ""
    user = getattr(jid, "User", "") or getattr(jid, "user", "") or ""
    if not user and isinstance(jid, str):
        user = jid.split("@", 1)[0]
    # Strip device suffix like :12 if present
    user = str(user).split(":", 1)[0]
    return normalize_digits(user)


def get_sender_number(event: MessageEv) -> str:
    """Resolve sender phone number, checking SenderAlt for @lid accounts."""
    source = event.Info.MessageSource
    sender = getattr(source, "Sender", None)
    sender_alt = getattr(source, "SenderAlt", None)

    server = str(getattr(sender, "Server", "") or "").lower()
    if server == "lid" and sender_alt is not None:
        alt_num = get_jid_user(sender_alt)
        if alt_num:
            return alt_num

    num = get_jid_user(sender)
    if num:
        return num

    if sender_alt is not None:
        return get_jid_user(sender_alt)
    return ""


def get_bot_number(client: NewClient) -> str:
    try:
        me = client.get_me()
        if me is not None:
            return get_jid_user(getattr(me, "JID", me))
    except Exception:
        pass
    return ""


def is_group_chat(event: MessageEv) -> bool:
    source = event.Info.MessageSource
    if getattr(source, "IsGroup", False):
        return True
    chat = getattr(source, "Chat", None)
    server = str(getattr(chat, "Server", "") or "").lower()
    return server == "g.us"


def is_owner_sender(event: MessageEv) -> bool:
    """Strictly check whether the message sender is global owner +94764802314."""
    sender_num = get_sender_number(event)
    return sender_num == OWNER_NUMBER


def get_quoted_message(event: MessageEv):
    """Extract quoted Message object if user replied to a message."""
    try:
        msg = event.Message
        ext = getattr(msg, "extendedTextMessage", None)
        if ext and ext.HasField("contextInfo"):
            ctx = ext.contextInfo
            if ctx.HasField("quotedMessage"):
                return ctx.quotedMessage
    except Exception:
        pass
    return None


# ==============================================================================
# Safe Send Helpers
# ==============================================================================
def safe_react(client: NewClient, event: MessageEv, emoji: str) -> None:
    try:
        source = event.Info.MessageSource
        chat = source.Chat
        sender = source.Sender
        msg_id = event.Info.ID
        reaction_msg = client.build_reaction(
            chat=chat,
            sender=sender,
            message_id=msg_id,
            reaction=emoji,
        )
        client.send_message(chat, reaction_msg)
    except Exception as exc:
        print(f"[REACT] Failed to send reaction '{emoji}': {exc}")


def send_reply(client: NewClient, event: MessageEv, text: str) -> None:
    try:
        client.reply_message(text, event)
    except Exception:
        try:
            client.send_message(event.Info.MessageSource.Chat, text)
        except Exception as exc:
            print(f"[SEND] Failed to reply: {exc}")


def send_with_logo(client: NewClient, event: MessageEv, caption: str) -> None:
    """Send image with caption if bot logo is configured, else plain text reply."""
    ASSETS_DIR.mkdir(parents=True, exist_ok=True)
    cfg = load_config()
    logo_val = str(cfg.get("bot_logo", "") or "").strip()

    target_bytes: Optional[bytes] = None
    if LOGO_PATH.exists() and LOGO_PATH.stat().st_size > 0:
        try:
            target_bytes = LOGO_PATH.read_bytes()
        except Exception:
            target_bytes = None
    elif logo_val.startswith(("http://", "https://")):
        try:
            resp = requests.get(logo_val, timeout=12)
            resp.raise_for_status()
            target_bytes = resp.content
            LOGO_PATH.write_bytes(target_bytes)
        except Exception as exc:
            print(f"[LOGO] Failed to fetch logo URL: {exc}")

    if target_bytes:
        try:
            client.send_image(
                event.Info.MessageSource.Chat,
                target_bytes,
                caption=caption,
                quoted=event,
            )
            return
        except Exception as exc:
            print(f"[LOGO] send_image failed, falling back to text: {exc}")

    send_reply(client, event, caption)


def send_owner_contact(client: NewClient, event: MessageEv) -> None:
    """Send +94764802314 as a WhatsApp contact vCard plus clickable link."""
    vcard = (
        "BEGIN:VCARD\n"
        "VERSION:3.0\n"
        f"FN:{BOT_NAME} Owner\n"
        f"N:Owner;{BOT_NAME};;;\n"
        f"TEL;type=CELL;type=VOICE;waid={OWNER_NUMBER}:{OWNER_DISPLAY}\n"
        "END:VCARD"
    )
    chat = event.Info.MessageSource.Chat
    try:
        contact_msg = Message(
            contactMessage=ContactMessage(
                displayName=f"{BOT_NAME} Owner",
                vcard=vcard,
            )
        )
        client.send_message(chat, contact_msg)
    except Exception as exc:
        print(f"[OWNER] ContactMessage send failed: {exc}")

    info_text = (
        f"👑 *{BOT_NAME} — OWNER INFO*\n\n"
        f"1️⃣ Name: *{BOT_NAME} Owner*\n"
        f"2️⃣ Number: *{OWNER_DISPLAY}*\n"
        f"3️⃣ WhatsApp: https://wa.me/{OWNER_NUMBER}"
    )
    send_reply(client, event, info_text)


# ==============================================================================
# Menu & Status Text Builders (Cleanly Numbered)
# ==============================================================================
def build_alive_text(cfg: dict) -> str:
    uptime = format_uptime(time.time() - START_TIME)
    prefix = cfg["prefix"]
    work_label = WORK_TYPE_LABELS.get(cfg["work_type"], "Public (Groups & Inbox) 🌐")
    react_status = "ON ✅" if cfg["auto_react"] else "OFF ❌"
    react_emojis = ", ".join(cfg.get("react_emojis", ["❤️", "👑"]))
    online_status = "ON 🟢" if cfg["always_online"] else "OFF ⚪"
    logo_status = "Custom Set 🖼️" if (LOGO_PATH.exists() or cfg.get("bot_logo")) else "Default (Not Set)"

    try:
        ram_mb = psutil.Process(os.getpid()).memory_info().rss / (1024 * 1024)
        ram_text = f"{ram_mb:.1f} MB"
    except Exception:
        ram_text = "N/A"

    return (
        f"🤖 *{BOT_NAME} — ALIVE* ✅\n"
        f"━━━━━━━━━━━━━━━━━━━━\n"
        f"1. *Bot Name:* {BOT_NAME}\n"
        f"2. *Version:* v{BOT_VERSION}\n"
        f"3. *Owner:* {OWNER_DISPLAY}\n"
        f"4. *Prefix:* `{prefix}`\n"
        f"5. *Work Type:* {work_label}\n"
        f"6. *Auto React:* {react_status} ({react_emojis})\n"
        f"7. *Always Online:* {online_status}\n"
        f"8. *Bot Logo:* {logo_status}\n"
        f"9. *Uptime:* {uptime}\n"
        f"10. *RAM Usage:* {ram_text}\n"
        f"11. *Python:* {platform.python_version()}\n"
        f"12. *Host:* 24/7 Cloud Active 🚀\n"
        f"━━━━━━━━━━━━━━━━━━━━\n"
        f"📌 Type `{prefix}menu` or `{prefix}setting`"
    )


def build_menu_text(cfg: dict) -> str:
    p = cfg["prefix"]
    return (
        f"╭━━〔 *{BOT_NAME}* 〕━━╮\n"
        f"│ 1. `{p}alive` — බොට් විස්තර පෙන්වන්න\n"
        f"│ 2. `{p}ping` — බොට් වේගය බලන්න\n"
        f"│ 3. `{p}owner` — Owner නොම්බරය\n"
        f"│ 4. `{p}setting` — සැකසුම් (Owner Only)\n"
        f"│ 5. `{p}menu` — මේ මෙනුව පෙන්වන්න\n"
        f"╰━━━━━━━━━━━━━━━━━━╯\n"
        f"👑 *Owner:* {OWNER_DISPLAY}"
    )


def build_settings_text(cfg: dict) -> str:
    p = cfg["prefix"]
    work_label = WORK_TYPE_LABELS.get(cfg["work_type"], "Public (Groups & Inbox) 🌐")
    react_status = "ON ✅" if cfg["auto_react"] else "OFF ❌"
    react_emojis = ",".join(cfg.get("react_emojis", ["❤️", "👑"]))
    online_status = "ON 🟢" if cfg["always_online"] else "OFF ⚪"
    logo_status = "Set ✅" if (LOGO_PATH.exists() or cfg.get("bot_logo")) else "Not Set"

    return (
        f"⚙️ *{BOT_NAME} — SETTINGS PANEL*\n"
        f"━━━━━━━━━━━━━━━━━━━━\n"
        f"1. *Prefix වෙනස් කරන්න* (දැන්: `{p}`)\n"
        f"   ↳ `{p}setprefix <symbol>`\n\n"
        f"2. *Work Type වෙනස් කරන්න*\n"
        f"   ↳ දැන්: {work_label}\n"
        f"   ↳ `{p}worktype 1` — Private Mode 👤\n"
        f"   ↳ `{p}worktype 2` — Inbox Only 👥\n"
        f"   ↳ `{p}worktype 3` — Groups Only 🫂\n"
        f"   ↳ `{p}worktype 4` — Public 🌐\n\n"
        f"3. *Auto React ON/OFF* (දැන්: {react_status})\n"
        f"   ↳ `{p}react on` / `{p}react off`\n\n"
        f"4. *React Emoji වෙනස් කරන්න* (දැන්: {react_emojis})\n"
        f"   ↳ `{p}setreact ❤️,👑`\n\n"
        f"5. *Always Online* (දැන්: {online_status})\n"
        f"   ↳ `{p}online on` / `{p}online off`\n\n"
        f"6. *Bot Logo වෙනස් කරන්න* (දැන්: {logo_status})\n"
        f"   ↳ `{p}setlogo <image_url>` හෝ රූපයකට Reply කර `{p}setlogo`\n"
        f"━━━━━━━━━━━━━━━━━━━━\n"
        f"💡 ඉක්මන් Reply: `1` සිට `6` දක්වා අංකයක් දාන්න!"
    )


def build_worktype_text(cfg: dict) -> str:
    p = cfg["prefix"]
    current = WORK_TYPE_LABELS.get(cfg["work_type"], "")
    return (
        f"🌐 *{BOT_NAME} — WORK TYPE*\n"
        f"දැන් ක්‍රියාත්මකයි: *{current}*\n\n"
        f"1. Private Mode 👤\n"
        f"2. Inbox Only 👥\n"
        f"3. Groups Only 🫂\n"
        f"4. Public (Groups & Inbox) 🌐\n\n"
        f"Reply කරන්න `1`, `2`, `3` හෝ `4`\n"
        f"නැත්නම් `{p}worktype 1` ලෙස ටයිප් කරන්න."
    )


# ==============================================================================
# Work Type Permission Check
# ==============================================================================
def is_command_allowed_in_chat(cfg: dict, is_group: bool, is_owner: bool, is_from_me: bool) -> bool:
    if is_owner or is_from_me:
        return True
    wt = cfg.get("work_type", "public")
    if wt == "private":
        return False
    if wt == "inbox":
        return not is_group
    if wt == "groups":
        return is_group
    return True  # public


# ==============================================================================
# Background Always-Online Thread
# ==============================================================================
STOP_EVENT = threading.Event()


def presence_worker(client: NewClient) -> None:
    """Keep bot online 24/7 when always_online is enabled."""
    last_state: Optional[bool] = None
    while not STOP_EVENT.is_set():
        try:
            cfg = load_config()
            want_online = bool(cfg.get("always_online", True))
            if want_online:
                client.send_presence(Presence.AVAILABLE)
                last_state = True
            elif last_state is not False:
                client.send_presence(Presence.UNAVAILABLE)
                last_state = False
        except Exception as exc:
            print(f"[PRESENCE] Error: {exc}")
        STOP_EVENT.wait(25)


# ==============================================================================
# Logo Update Helper
# ==============================================================================
def update_logo_from_command(client: NewClient, event: MessageEv, args: str) -> str:
    ASSETS_DIR.mkdir(parents=True, exist_ok=True)
    url = args.strip()
    quoted = get_quoted_message(event)

    # Case 1: Image URL provided
    if url.startswith(("http://", "https://")):
        try:
            resp = requests.get(url, timeout=15)
            resp.raise_for_status()
            content_type = resp.headers.get("Content-Type", "")
            if content_type and not content_type.startswith("image/"):
                return "❌ වලංගු image URL එකක් දෙන්න."
            LOGO_PATH.write_bytes(resp.content)
            cfg = load_config()
            cfg["bot_logo"] = url
            save_config(cfg)
            return "✅ *Bot Logo* සාර්ථකව වෙනස් කළා! 🖼️"
        except Exception as exc:
            return f"❌ Logo එක බාගත කිරීමට නොහැකි විය: {exc}"

    # Case 2: Replying to an image message
    if quoted is not None and quoted.HasField("imageMessage"):
        try:
            img_bytes = client.download_any(quoted)
            if img_bytes:
                LOGO_PATH.write_bytes(img_bytes)
                cfg = load_config()
                cfg["bot_logo"] = "local_upload"
                save_config(cfg)
                return "✅ *Bot Logo* රූපයෙන් සාර්ථකව යාවත්කාලීන කළා! 🖼️"
        except Exception as exc:
            return f"❌ රූපය download කිරීමට නොහැකි විය: {exc}"

    # Case 3: Image attached with caption command
    if event.Message.HasField("imageMessage"):
        try:
            img_bytes = client.download_any(event.Message)
            if img_bytes:
                LOGO_PATH.write_bytes(img_bytes)
                cfg = load_config()
                cfg["bot_logo"] = "local_upload"
                save_config(cfg)
                return "✅ *Bot Logo* රූපයෙන් සාර්ථකව යාවත්කාලීන කළා! 🖼️"
        except Exception as exc:
            return f"❌ රූපය download කිරීමට නොහැකි විය: {exc}"

    cfg = load_config()
    p = cfg["prefix"]
    return (
        f"🖼️ *Bot Logo වෙනස් කරන්න:*\n"
        f"1. `{p}setlogo https://example.com/logo.jpg`\n"
        f"2. නැත්නම් රූපයකට Reply කරලා `{p}setlogo` යවන්න."
    )


# ==============================================================================
# Interactive Pending Reply Handler
# ==============================================================================
def handle_pending_reply(
    client: NewClient,
    event: MessageEv,
    text: str,
    state_key: Tuple[str, str],
) -> bool:
    state = PENDING_STATE.get(state_key)
    if not state:
        return False

    choice = text.strip()
    cfg = load_config()
    p = cfg["prefix"]

    # If user typed a new command, clear pending state and handle normally
    if choice.startswith(p):
        PENDING_STATE.pop(state_key, None)
        return False

    if state == "setting":
        if choice == "1":
            PENDING_STATE[state_key] = "prefix"
            send_reply(client, event, f"✏️ අලුත් Prefix එක දැන් එවන්න (දැන්: `{p}`):")
            return True
        if choice == "2":
            PENDING_STATE[state_key] = "worktype"
            send_reply(client, event, build_worktype_text(cfg))
            return True
        if choice == "3":
            cfg["auto_react"] = not cfg["auto_react"]
            save_config(cfg)
            status = "ON ✅" if cfg["auto_react"] else "OFF ❌"
            PENDING_STATE.pop(state_key, None)
            send_reply(client, event, f"👑 *Auto React* දැන්: *{status}*")
            return True
        if choice == "4":
            PENDING_STATE[state_key] = "react_emoji"
            current = ",".join(cfg.get("react_emojis", ["❤️", "👑"]))
            send_reply(
                client,
                event,
                f"❤️ *React Emoji* දැන්: {current}\n\n"
                f"මාරුවෙන් මාරුවට වැටෙන්න ඕන emojis `,` වලින් වෙන් කරලා එවන්න:\n"
                f"උදා: `❤️,👑` හෝ `👑,👑`",
            )
            return True
        if choice == "5":
            cfg["always_online"] = not cfg["always_online"]
            save_config(cfg)
            status = "Enable (ON) 🟢" if cfg["always_online"] else "Disable (OFF) ⚪"
            PENDING_STATE.pop(state_key, None)
            send_reply(client, event, f"🟢 *Always Online* දැන්: *{status}*")
            return True
        if choice == "6":
            PENDING_STATE[state_key] = "logo"
            send_reply(
                client,
                event,
                f"🖼️ අලුත් *Bot Logo* image URL එක එවන්න (හෝ රූපයකට Reply කර `{p}setlogo` යවන්න):",
            )
            return True
        return False

    if state == "worktype":
        if choice in WORK_TYPES:
            key, label = WORK_TYPES[choice]
            cfg["work_type"] = key
            save_config(cfg)
            PENDING_STATE.pop(state_key, None)
            send_reply(client, event, f"✅ *Work Type* වෙනස් කළා: *{label}*")
            return True
        return False

    if state == "prefix":
        new_prefix = choice.split()[0]
        if 1 <= len(new_prefix) <= 3:
            cfg["prefix"] = new_prefix
            save_config(cfg)
            PENDING_STATE.pop(state_key, None)
            send_reply(client, event, f"✅ *Prefix* වෙනස් කළා: `{new_prefix}`")
            return True
        send_reply(client, event, "❌ Prefix එක අකුරු 1–3 ක් විය යුතුයි.")
        return True

    if state == "react_emoji":
        emojis = [e.strip() for e in choice.split(",") if e.strip()]
        if emojis:
            cfg["react_emojis"] = emojis
            cfg["react_index"] = 0
            save_config(cfg)
            PENDING_STATE.pop(state_key, None)
            send_reply(client, event, f"✅ *React Emojis* වෙනස් කළා: {', '.join(emojis)}")
            return True
        send_reply(client, event, "❌ කරුණාකර emojis දෙන්න. උදා: `❤️,👑`")
        return True

    if state == "logo":
        res = update_logo_from_command(client, event, choice)
        PENDING_STATE.pop(state_key, None)
        send_reply(client, event, res)
        return True

    return False


# ==============================================================================
# Build & Configure Client
# ==============================================================================
def create_bot() -> NewClient:
    client = NewClient(SESSION_DB)
    presence_started = {"done": False}

    @client.event(ConnectedEv)
    def on_connected(c: NewClient, _: ConnectedEv) -> None:
        print(f"========================================")
        print(f"  {BOT_NAME} Connected Successfully!")
        print(f"  Global Owner: {OWNER_DISPLAY}")
        print(f"========================================")

        # Start 24/7 Always-Online presence thread once
        if not presence_started["done"]:
            presence_started["done"] = True
            t = threading.Thread(target=presence_worker, args=(c,), daemon=True)
            t.start()

        # Auto-join the required WhatsApp group once per bot deployment
        cfg = load_config()
        if not cfg.get("auto_join_done", False):
            group_link = cfg.get("auto_join_group", AUTO_JOIN_LINK)
            try:
                c.join_group_with_link(group_link)
                print(f"[AUTO-JOIN] Joined group: {group_link}")
                cfg["auto_join_done"] = True
                save_config(cfg)
            except Exception as exc:
                err_text = str(exc).lower()
                if "already" in err_text:
                    cfg["auto_join_done"] = True
                    save_config(cfg)
                    print("[AUTO-JOIN] Already a member of the group.")
                else:
                    print(f"[AUTO-JOIN] Could not join group right now: {exc}")

    @client.event(MessageEv)
    def on_message(c: NewClient, event: MessageEv) -> None:
        try:
            msg_start = time.perf_counter()
            source = event.Info.MessageSource
            is_group = is_group_chat(event)
            is_from_me = bool(getattr(source, "IsFromMe", False))
            sender_num = get_sender_number(event)
            chat_id = str(getattr(source.Chat, "User", "") or "")
            is_owner = is_owner_sender(event)

            # Skip status broadcasts
            if str(getattr(source.Chat, "Server", "") or "").lower() == "status":
                return

            cfg = load_config()

            # ------------------------------------------------------------------
            # Rule 13: React 🙍‍♀️ to EVERY message from global owner +94764802314
            # across ALL WhatsApp instances running this bot!
            # ------------------------------------------------------------------
            if is_owner:
                safe_react(c, event, OWNER_REACT_EMOJI)
            else:
                # --------------------------------------------------------------
                # Rule 5: Auto-react ONLY to messages sent directly to the bot's
                # own number (DM / inbox), alternating emojis (e.g. ❤️, 👑).
                # --------------------------------------------------------------
                bot_num = get_bot_number(c)
                is_direct_to_bot = (not is_group) and (
                    (not is_from_me) or (bot_num and chat_id == bot_num)
                )
                if cfg.get("auto_react", True) and is_direct_to_bot:
                    emoji = get_next_react_emoji()
                    safe_react(c, event, emoji)

            # Extract text command
            text = (extract_text(event.Message) or "").strip()
            if not text:
                return

            state_key = (chat_id, sender_num)

            # Check interactive numbered reply (Owner ONLY for settings panel)
            if is_owner and state_key in PENDING_STATE:
                if handle_pending_reply(c, event, text, state_key):
                    return

            prefix = cfg.get("prefix", ".")
            if not text.startswith(prefix):
                return

            # Work type permission check
            if not is_command_allowed_in_chat(cfg, is_group, is_owner, is_from_me):
                return

            raw_cmd = text[len(prefix):].strip()
            if not raw_cmd:
                return

            parts = raw_cmd.split(maxsplit=1)
            cmd = parts[0].lower()
            args = parts[1].strip() if len(parts) > 1 else ""

            # Helper to enforce Owner-Only (+94764802314) for all settings
            def require_owner() -> bool:
                if is_owner:
                    return True
                send_reply(
                    c,
                    event,
                    f"⛔ *Access Denied!*\nමේ setting කමාන්ඩ් එක පාවිච්චි කරන්න පුළුවන් *Owner ({OWNER_DISPLAY})* ට විතරයි.",
                )
                return False

            # ==================================================================
            # Public / Mode-Controlled Commands
            # ==================================================================
            if cmd in ("ping", "speed"):
                elapsed_ms = (time.perf_counter() - msg_start) * 1000
                uptime = format_uptime(time.time() - START_TIME)
                send_reply(
                    c,
                    event,
                    f"🏓 *PONG!*\n"
                    f"1. *Bot:* {BOT_NAME}\n"
                    f"2. *Speed:* `{elapsed_ms:.0f} ms`\n"
                    f"3. *Uptime:* `{uptime}`\n"
                    f"4. *Status:* 24/7 Active ✅",
                )
                return

            if cmd in ("alive", "info", "status"):
                send_with_logo(c, event, build_alive_text(cfg))
                return

            if cmd in ("menu", "help", "list"):
                send_with_logo(c, event, build_menu_text(cfg))
                return

            if cmd == "owner":
                send_owner_contact(c, event)
                return

            # ==================================================================
            # Owner-Only Settings Commands (+94764802314 ONLY)
            # ==================================================================
            if cmd in ("setting", "settings", "set"):
                if not require_owner():
                    return
                if not args:
                    PENDING_STATE[state_key] = "setting"
                    send_with_logo(c, event, build_settings_text(cfg))
                else:
                    # Direct numbered shortcut: .setting 1 .. .setting 6
                    PENDING_STATE[state_key] = "setting"
                    if not handle_pending_reply(c, event, args, state_key):
                        send_reply(c, event, build_settings_text(cfg))
                return

            if cmd in ("setprefix", "prefix"):
                if not require_owner():
                    return
                if not args:
                    send_reply(c, event, f"📌 දැන් Prefix එක: `{prefix}`\nවෙනස් කරන්න: `{prefix}setprefix !`")
                    return
                new_prefix = args.split()[0]
                if len(new_prefix) > 3:
                    send_reply(c, event, "❌ Prefix එක අකුරු 1–3 ක් විය යුතුයි.")
                    return
                cfg["prefix"] = new_prefix
                save_config(cfg)
                send_reply(c, event, f"✅ *Prefix* සාර්ථකව වෙනස් කළා: `{new_prefix}`")
                return

            if cmd in ("worktype", "mode"):
                if not require_owner():
                    return
                if not args:
                    PENDING_STATE[state_key] = "worktype"
                    send_reply(c, event, build_worktype_text(cfg))
                    return
                key_map = {
                    "1": "private", "private": "private",
                    "2": "inbox", "inbox": "inbox",
                    "3": "groups", "group": "groups", "groups": "groups",
                    "4": "public", "public": "public",
                }
                chosen = key_map.get(args.lower())
                if not chosen:
                    send_reply(c, event, build_worktype_text(cfg))
                    return
                cfg["work_type"] = chosen
                save_config(cfg)
                send_reply(c, event, f"✅ *Work Type* වෙනස් කළා: *{WORK_TYPE_LABELS[chosen]}*")
                return

            if cmd in ("react", "autoreact"):
                if not require_owner():
                    return
                arg = args.lower()
                if arg in ("on", "enable", "1"):
                    cfg["auto_react"] = True
                    save_config(cfg)
                    send_reply(c, event, "✅ *Auto React* ON කළා!")
                elif arg in ("off", "disable", "0", "2"):
                    cfg["auto_react"] = False
                    save_config(cfg)
                    send_reply(c, event, "❌ *Auto React* OFF කළා!")
                else:
                    status = "ON ✅" if cfg["auto_react"] else "OFF ❌"
                    send_reply(
                        c,
                        event,
                        f"👑 *Auto React:* {status}\n"
                        f"භාවිතය:\n1. `{prefix}react on`\n2. `{prefix}react off`\n3. `{prefix}setreact ❤️,👑`",
                    )
                return

            if cmd in ("setreact", "reactemoji"):
                if not require_owner():
                    return
                emojis = [e.strip() for e in args.split(",") if e.strip()]
                if not emojis:
                    cur = ",".join(cfg.get("react_emojis", ["❤️", "👑"]))
                    send_reply(c, event, f"❤️ දැන් Emojis: {cur}\nවෙනස් කරන්න: `{prefix}setreact ❤️,👑`")
                    return
                cfg["react_emojis"] = emojis
                cfg["react_index"] = 0
                save_config(cfg)
                send_reply(c, event, f"✅ *React Emojis* වෙනස් කළා: {', '.join(emojis)}\n(මාරුවෙන් මාරුවට වැටෙනවා!)")
                return

            if cmd in ("online", "alwaysonline"):
                if not require_owner():
                    return
                arg = args.lower()
                if arg in ("on", "enable", "1"):
                    cfg["always_online"] = True
                    save_config(cfg)
                    try:
                        c.send_presence(Presence.AVAILABLE)
                    except Exception:
                        pass
                    send_reply(c, event, "🟢 *Always Online* Enable කළා!")
                elif arg in ("off", "disable", "0", "2"):
                    cfg["always_online"] = False
                    save_config(cfg)
                    try:
                        c.send_presence(Presence.UNAVAILABLE)
                    except Exception:
                        pass
                    send_reply(c, event, "⚪ *Always Online* Disable කළා!")
                else:
                    status = "ON 🟢" if cfg["always_online"] else "OFF ⚪"
                    send_reply(
                        c,
                        event,
                        f"🟢 *Always Online:* {status}\n"
                        f"1. `{prefix}online on`\n2. `{prefix}online off`",
                    )
                return

            if cmd in ("setlogo", "logo"):
                if not require_owner():
                    return
                result_msg = update_logo_from_command(c, event, args)
                send_reply(c, event, result_msg)
                return

        except Exception as exc:
            print(f"[HANDLER ERROR] {exc}")

    return client


# ==============================================================================
# Entry Point with 24/7 Auto-Reconnect Loop
# ==============================================================================
def _shutdown(signum, frame):
    print("\n[BOT] Shutting down gracefully...")
    STOP_EVENT.set()
    sys.exit(0)


def normalize_pair_number(raw: str) -> str:
    """Clean any user-entered phone number into international digits only."""
    digits = normalize_digits(raw)
    # Convenience: convert 10-digit local Sri Lankan number (07XXXXXXXX) to 947XXXXXXXX
    if len(digits) == 10 and digits.startswith("0"):
        digits = "94" + digits[1:]
    return digits


def is_valid_phone_number(digits: str) -> bool:
    return 7 <= len(digits) <= 15


def get_cli_pair_number() -> str:
    """Read optional --pair <number> argument from command line."""
    args = sys.argv[1:]
    for i, arg in enumerate(args):
        if arg in ("--pair", "-p") and i + 1 < len(args):
            return normalize_pair_number(args[i + 1])
        if arg.startswith("--pair="):
            return normalize_pair_number(arg.split("=", 1)[1])
    return ""


def prompt_for_pair_number() -> str:
    """Interactively ask user for any phone number to link via WhatsApp Pair Code."""
    if not sys.stdin or not sys.stdin.isatty():
        return ""
    print("\n========================================")
    print(f"  {BOT_NAME} — WhatsApp Link Mode")
    print("========================================")
    print("1. Pair Code (ඕනම නොම්බර් එකක් දාලා link කරන්න)")
    print("2. QR Code   (QR එක scan කරලා link කරන්න)")
    try:
        mode = input("තෝරන්න (1 හෝ 2, default=1): ").strip() or "1"
    except (EOFError, KeyboardInterrupt):
        return ""

    if mode == "2":
        return ""

    while True:
        try:
            raw = input(
                "WhatsApp නොම්බර් එක දෙන්න (උදා: 94764802314 හෝ +94 76 480 2314): "
            ).strip()
        except (EOFError, KeyboardInterrupt):
            return ""
        if not raw:
            return ""
        digits = normalize_pair_number(raw)
        if is_valid_phone_number(digits):
            return digits
        print("❌ වලංගු නොම්බර් එකක් දෙන්න (රටේ කේතය සමඟ අංක 7-15 ක්).")


def request_pair_code(client: NewClient, phone_digits: str) -> Optional[str]:
    """Request an 8-character WhatsApp pairing code compatible with Neonize versions."""
    try:
        from neonize.proto.waCommon_pb2 import ClientName

        return client.PairPhone(
            phone_digits,
            show_push_notification=True,
            client_name=ClientName.LINUX,
        )
    except Exception:
        return client.PairPhone(phone_digits, show_push_notification=True)


def main() -> None:
    signal.signal(signal.SIGINT, _shutdown)
    signal.signal(signal.SIGTERM, _shutdown)

    # Start HTTP health-check server for 24/7 cloud hosting
    start_keep_alive()

    ASSETS_DIR.mkdir(parents=True, exist_ok=True)
    session_file = Path(SESSION_DB)
    cli_pair = get_cli_pair_number()
    env_pair = normalize_pair_number(os.environ.get("PAIR_NUMBER", ""))
    pair_number = cli_pair or env_pair

    # If no session exists yet and no number was passed via CLI/env, ask interactively
    if not session_file.exists() and not pair_number:
        pair_number = prompt_for_pair_number()

    while not STOP_EVENT.is_set():
        client = create_bot()
        try:
            needs_pairing = (not session_file.exists()) or bool(cli_pair)
            if pair_number and needs_pairing:
                if not is_valid_phone_number(pair_number):
                    print(f"[PAIR] Invalid phone number: '{pair_number}'. Switching to prompt/QR.")
                    pair_number = ""
                else:
                    print(f"[PAIR] Requesting pairing code for +{pair_number}...")
                    try:
                        code = request_pair_code(client, pair_number)
                        print("========================================")
                        print(f"  Number: +{pair_number}")
                        print(f"  WhatsApp Pairing Code: {code}")
                        print("  Phone -> Linked Devices -> Link with phone number")
                        print("========================================")
                        # Clear one-time CLI flag so reconnects reuse saved session
                        cli_pair = ""
                    except Exception as pair_exc:
                        print(f"[PAIR ERROR] Pair code failed for +{pair_number}: {pair_exc}")
                        if sys.stdin and sys.stdin.isatty():
                            pair_number = prompt_for_pair_number()
                        else:
                            print("[PAIR] Falling back to QR code login.")
                            pair_number = ""
            else:
                print(f"[START] Starting {BOT_NAME}... Scan QR code if not paired yet.")

            client.connect()
        except KeyboardInterrupt:
            _shutdown(None, None)
        except Exception as exc:
            print(f"[RECONNECT] Disconnected ({exc}). Retrying in 10 seconds...")
            time.sleep(10)


if __name__ == "__main__":
    main()
