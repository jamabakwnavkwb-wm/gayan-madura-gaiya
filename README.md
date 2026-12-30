# 𝗚𝗠 𝗚𝗔𝗜𝗬𝗔 — Python WhatsApp Bot (24/7 Guide)

## 1. අන්තර්ගත ගොනු (Files)
- `bot.py` — බොට් එකේ සම්පූර්ණ Python code එක
- `config.json` — සැකසුම් සුරැකෙන ගොනුව (Prefix, Work Type, React Emoji, Always Online, Bot Logo)
- `keep_alive.py` — 24/7 hosting සඳහා HTTP health server එක
- `requirements.txt` — අවශ්‍ය Python packages
- `Procfile` — start command (`worker: python bot.py`)

## 2. https://hosting.jchege.tech මත Run කරන විදිහ
1. **https://hosting.jchege.tech** වෙත Log in වී අලුත් Python project / app එකක් සාදන්න.
2. මේ ගොනු සියල්ල (`bot.py`, `config.json`, `keep_alive.py`, `requirements.txt`, `Procfile`) upload කරන්න (හෝ `GM_GAIYA_WhatsApp_Bot.zip` unzip කර upload කරන්න).
3. Start / Run command එක ලෙස `python bot.py` දෙන්න.
4. Packages install වන තුරු මොහොතක් රැඳී සිටින්න (`pip install -r requirements.txt`).
5. **WhatsApp Link කරන ක්‍රම 2ක් තියෙනවා:**
   - **ක්‍රමය A (QR Code):** Console එකේ පෙන්වන QR code එක WhatsApp → Linked Devices හරහා scan කරන්න.
   - **ක්‍රමය B (Pair Code):** Environment Variables වලට `PAIR_NUMBER=947XXXXXXXX` (අංක පමණක්, `+` නැතුව) එකතු කරලා Start කරන්න. Console එකේ එන 8-character code එක Phone එකේ *Link with phone number* තැනට දාන්න.
6. Link වූ පසු බොට් එක **24/7** ක්‍රියාත්මක වන අතර `https://chat.whatsapp.com/Dmxp9uNBKPY7NGxC6w3cjW` ගෘප් එකට ඉබේම join වේ.

## 3. කමාන්ඩ් ලැයිස්තුව (අංක පිළිවෙලට)
1. `.alive` — බොට් විස්තර සියල්ල පෙන්වන්න
2. `.ping` — බොට් වේගය (ms) සහ Uptime බලන්න
3. `.owner` — Owner Contact Card (`+94764802314`)
4. `.menu` — මෙනුව පෙන්වන්න
5. `.setting` — සැකසුම් පැනලය *(+94764802314 ට පමණි)*
6. `.setprefix !` — Prefix වෙනස් කරන්න *(+94764802314 ට පමණි)*
7. `.worktype 1|2|3|4` — Work Type වෙනස් කරන්න *(+94764802314 ට පමණි)*
   - `1` = Private Mode 👤
   - `2` = Inbox Only 👥
   - `3` = Groups Only 🫂
   - `4` = Public (Groups & Inbox) 🌐
8. `.react on` / `.react off` — Auto React ON/OFF *(+94764802314 ට පමණි)*
9. `.setreact ❤️,👑` — මාරුවෙන් මාරුවට වැටෙන React emojis වෙනස් කරන්න *(+94764802314 ට පමණි)*
10. `.online on` / `.online off` — Always Online Enable/Disable *(+94764802314 ට පමණි)*
11. `.setlogo <url>` හෝ රූපයකට Reply කර `.setlogo` — Bot Logo වෙනස් කරන්න *(+94764802314 ට පමණි)*

## 4. Global Owner Security
- **Owner Number:** `+94764802314`
- මේ බොට් එක පාවිච්චි කරන **ඕනෑම** WhatsApp account එකකින් `+94764802314` දාන හැම මැසේජ් එකකටම ඉබේම `🙍‍♀️` රියැක්ට් එක වැටේ.
- Setting කමාන්ඩ් සියල්ල ක්‍රියාත්මක කළ හැක්කේ `+94764802314` නොම්බරයට පමණි.
