// Бот для оновлення слів гри «Шпигун».
// Запускається GitHub Actions кожні ~10 хвилин: читає нові повідомлення боту,
// оновлює words.txt і відповідає в Телеграмі. Сервер не потрібен.
//
// Змінні: BOT_TOKEN (секрет від @BotFather), ADMIN_IDS (ваші Telegram ID через кому).
import fs from 'node:fs';

const TOKEN = process.env.BOT_TOKEN;
const ADMINS = (process.env.ADMIN_IDS || '').split(',').map(s => s.trim()).filter(Boolean);
const FILE = new URL('../words.txt', import.meta.url);
if (!TOKEN) { console.error('Немає BOT_TOKEN'); process.exit(1); }

const api = async (method, body) => {
  const r = await fetch(`https://api.telegram.org/bot${TOKEN}/${method}`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body || {}),
  });
  return r.json();
};
const say = (chat, text) => api('sendMessage', { chat_id: chat, text });

// --- Той самий формат, що читає гра ---
const LV = { e: 'легкі', m: 'середні', h: 'важкі' };
const split = s => [...new Set(String(s || '').split(/[,;\n]+/).map(x => x.trim()).filter(Boolean))];
function parse(text, def) {
  const out = new Map(); let cur = null, lv = 'm';
  for (let line of String(text).replace(/^﻿/, '').split(/\r?\n/)) {
    line = line.trim(); if (!line || line.startsWith('#')) continue;
    const t = line.match(/^\[(.+)\]$/);
    if (t) { cur = t[1].trim(); lv = 'm'; if (!out.has(cur)) out.set(cur, { n: cur, e: [], m: [], h: [] }); continue; }
    const l = line.match(/^(легк\S*|середн\S*|важк\S*|easy|medium|hard)\s*:(.*)$/i);
    if (l) { const w = l[1].toLowerCase(); lv = /^(легк|easy)/.test(w) ? 'e' : /^(важк|hard)/.test(w) ? 'h' : 'm'; line = l[2]; }
    if (!cur) { cur = def; if (!out.has(cur)) out.set(cur, { n: cur, e: [], m: [], h: [] }); }
    out.get(cur)[lv].push(...split(line));
  }
  for (const c of out.values()) for (const k of 'emh') c[k] = [...new Set(c[k])];
  return [...out.values()].filter(c => c.e.length + c.m.length + c.h.length);
}
const size = c => c.e.length + c.m.length + c.h.length;
const plural = (n, a, b, c) => { const m = n % 10, h = n % 100; return m == 1 && h != 11 ? a : m >= 2 && m <= 4 && (h < 10 || h >= 20) ? b : c; };
const header = text => (String(text).match(/^(#.*\r?\n|\s*\r?\n)*/) || [''])[0];
const serialize = (head, cats) => head + cats.map(c =>
  `[${c.n}]\n` + Object.entries(LV).filter(([k]) => c[k].length).map(([k, n]) => `${n}: ${c[k].join(', ')}`).join('\n')
).join('\n\n') + '\n';

const original = fs.readFileSync(FILE, 'utf8');
const head = header(original);
let cats = parse(original, 'Слова');
let changed = false;

const HELP = `Я оновлюю слова для гри «Шпигун».

• Надішліть файл .txt зі словами — нові теми додадуться, а слова для наявних тем допишуться до них. Нічого не зітреться.
• Щоб замінити тему повністю, напишіть у підписі до файлу «замінити».
• /words — надішлю файл з усіма словами. Відредагуйте його (можна й видаляти слова) і надішліть назад — я заміню все.
• /themes — список тем і кількість слів.
• /delete Назва теми — видалити тему.
• /id — дізнатися свій Telegram ID.

Формат файлу:
[Назва теми]
легкі: слово, слово
середні: слово, слово
важкі: слово, слово

Я перевіряю повідомлення раз на кілька хвилин, тож відповідь буде не миттєвою.`;

const upd = await api('getUpdates', { timeout: 0, allowed_updates: ['message'] });
if (!upd.ok) { console.error(upd); process.exit(1); }
let last = 0;

for (const u of upd.result) {
  last = u.update_id;
  const m = u.message; if (!m) continue;
  const chat = m.chat.id, uid = String(m.from?.id || ''), text = (m.text || '').trim();

  if (/^\/id/.test(text)) { await say(chat, `Ваш Telegram ID: ${uid}`); continue; }
  if (/^\/(start|help)/.test(text) && !ADMINS.includes(uid)) {
    await say(chat, 'Привіт! Відкрийте гру кнопкою меню внизу. Слова оновлює лише адміністратор.'); continue;
  }
  if (!ADMINS.includes(uid)) {
    if (m.document || text) await say(chat, `Змінювати слова може лише адміністратор. Ваш ID: ${uid}`);
    continue;
  }

  try {
    if (m.document) {
      const d = m.document;
      if (!/\.txt$/i.test(d.file_name || '') && d.mime_type !== 'text/plain') { await say(chat, 'Потрібен текстовий файл .txt'); continue; }
      if (d.file_size > 2_000_000) { await say(chat, 'Файл завеликий (більше 2 МБ).'); continue; }
      const f = await api('getFile', { file_id: d.file_id });
      const body = await (await fetch(`https://api.telegram.org/file/bot${TOKEN}/${f.result.file_path}`)).text();
      const add = parse(body, (d.file_name || 'Мій файл').replace(/\.[^.]+$/, ''));
      const n = add.reduce((a, c) => a + size(c), 0);
      if (!n) { await say(chat, 'У файлі не знайшлося слів. Перевірте формат: /help'); continue; }
      const report = [];
      const has = name => cats.findIndex(x => x.n.toLowerCase() === name.toLowerCase());
      const full = cats.length > 1 && cats.every(c => add.some(a => a.n.toLowerCase() === c.n.toLowerCase()));
      const replace = full || /замін/i.test(m.caption || '');
      if (full) {
        cats = add;
        report.push(`Це повний файл слів, замінив усе: ${add.length} ${plural(add.length, 'тема', 'теми', 'тем')}, ${n} ${plural(n, 'слово', 'слова', 'слів')}.`);
      } else for (const c of add) {
        const i = has(c.n);
        if (i < 0) { cats.push(c); report.push(`нова тема «${c.n}»: ${size(c)}`); }
        else if (replace) { report.push(`замінено «${cats[i].n}»: ${size(cats[i])} → ${size(c)}`); cats[i] = { ...c, n: cats[i].n }; }
        else {
          const o = cats[i], before = size(o);
          for (const k of 'emh') o[k] = [...new Set([...o[k], ...c[k]])];
          report.push(`додано в «${o.n}»: +${size(o) - before} (тепер ${size(o)})`);
        }
      }
      changed = true;
      await say(chat, `Готово!\n${report.join('\n')}\n\nУ грі слова з'являться за 1–2 хвилини.`);
    } else if (/^\/words/.test(text)) {
      const fd = new FormData();
      fd.append('chat_id', String(chat));
      fd.append('caption', 'Усі слова гри. Відредагуйте і надішліть назад.');
      fd.append('document', new Blob([serialize(head, cats)], { type: 'text/plain' }), 'words.txt');
      await fetch(`https://api.telegram.org/bot${TOKEN}/sendDocument`, { method: 'POST', body: fd });
    } else if (/^\/themes/.test(text)) {
      const total = cats.reduce((a, c) => a + size(c), 0);
      await say(chat, cats.map(c => `${c.n}: ${c.e.length} / ${c.m.length} / ${c.h.length}`).join('\n') + `\n\nУсього: ${total} ${plural(total, 'слово', 'слова', 'слів')} (легкі / середні / важкі)`);
    } else if (/^\/delete/.test(text)) {
      const name = text.replace(/^\/delete(@\S+)?/, '').trim().toLowerCase();
      const i = cats.findIndex(c => c.n.toLowerCase() === name);
      if (!name || i < 0) await say(chat, 'Не знайшов таку тему. Подивіться назви: /themes');
      else { const [c] = cats.splice(i, 1); changed = true; await say(chat, `Тему «${c.n}» видалено.`); }
    } else {
      await say(chat, HELP);
    }
  } catch (e) {
    console.error(e);
    await say(chat, 'Щось пішло не так, спробуйте ще раз.');
  }
}

if (last) await api('getUpdates', { offset: last + 1, timeout: 0 });
if (changed) { fs.writeFileSync(FILE, serialize(head, cats)); console.log('words.txt оновлено'); }
else console.log('Без змін');
