// ============================================================
// Графік можливих відключень ДТЕК «Одеські електромережі».
//
// Таблицю на сайті парсити не треба: сторінка несе готовий JSON у
// вигляді присвоєнь `DisconSchedule.preset = {...}`. Це і надійніше
// (перемалюють таблицю — нам байдуже), і точніше: у таблиці півгодини
// показані піктограмою, а в JSON вони окремими станами.
//
// Чому не з браузера: у відповіді ДТЕК немає заголовка
// Access-Control-Allow-Origin, тож застосунок дані взяти не може.
// Забирає їх ця функція, кладе у Firestore, а застосунок читає звідти.
// ============================================================

const URL_SHUTDOWNS = 'https://www.dtek-oem.com.ua/ua/shutdowns';
// Відкрите дзеркало тих самих даних ДТЕК (fact і preset у JSON) — ним живе й
// бот LightOff. Сайт ДТЕК стоїть за захистом від ботів і буває недоступний
// для сервера: у грудні 2026 графік у застосунку три тижні лишався старим.
const URL_MIRROR = 'https://raw.githubusercontent.com/Baskerville42/outage-data-ua/main/data/odesa.json';

// Словник самого ДТЕК (preset.time_type). Тут він потрібен цілим, бо
// назва стану оманлива: `yes` означає «світло Є», а не «відключення».
const STATES = {
    yes:     { off: 0,    text: 'Світло є' },
    no:      { off: 1,    text: 'Світла немає' },
    maybe:   { off: 1,    text: 'Можливе відключення', maybe: true },
    first:   { off: 0.5,  text: 'Не буде перші 30 хв', half: 'first' },
    second:  { off: 0.5,  text: 'Не буде другі 30 хв', half: 'second' },
    mfirst:  { off: 0.5,  text: 'Можливо не буде перші 30 хв', half: 'first', maybe: true },
    msecond: { off: 0.5,  text: 'Можливо не буде другі 30 хв', half: 'second', maybe: true }
};

/**
 * Дістає значення присвоєння `DisconSchedule.<name> = {...}` з HTML.
 *
 * Рахуємо дужки, а не шукаємо кінець регуляркою: усередині є рядки з
 * дужками (назви вулиць, лапки), і жадібний вираз обрізав би JSON
 * посеред даних.
 */
function extractAssignment(html, name) {
    const marker = `DisconSchedule.${name} = `;
    const start = html.indexOf(marker);
    if (start < 0) return null;
    const from = start + marker.length;

    let depth = 0, inStr = false, esc = false;
    for (let i = from; i < html.length; i++) {
        const c = html[i];
        if (inStr) {
            if (esc) esc = false;
            else if (c === '\\') esc = true;
            else if (c === '"') inStr = false;
            continue;
        }
        if (c === '"') { inStr = true; continue; }
        if (c === '{' || c === '[') depth++;
        else if (c === '}' || c === ']') {
            depth--;
            if (depth === 0) {
                try { return JSON.parse(html.slice(from, i + 1)); }
                catch { return null; }
            }
        }
    }
    return null;
}

/**
 * Розкладає добу однієї черги на відрізки без світла.
 *
 * Година з половинкою — це не «пів години десь усередині»: ДТЕК каже
 * саме яка половина. Тому 17:30–18:00 і 18:00–19:00 злипаються в один
 * відрізок 17:30–19:00, а не показуються двома.
 */
function daySlots(hours) {
    const raw = [];
    for (let h = 1; h <= 24; h++) {
        const st = STATES[hours[String(h)]];
        if (!st || !st.off) continue;
        const base = h - 1;
        const from = st.half === 'second' ? base + 0.5 : base;
        const to = st.half === 'first' ? base + 0.5 : base + 1;
        raw.push({ from, to, maybe: Boolean(st.maybe) });
    }

    const slots = [];
    for (const s of raw) {
        const last = slots[slots.length - 1];
        if (last && last.to === s.from && last.maybe === s.maybe) last.to = s.to;
        else slots.push({ ...s });
    }
    const hhmm = (v) => `${String(Math.floor(v)).padStart(2, '0')}:${v % 1 ? '30' : '00'}`;
    return slots.map(s => ({
        from: hhmm(s.from),
        to: hhmm(s.to === 24 ? 24 : s.to),
        hours: +(s.to - s.from).toFixed(2),
        maybe: s.maybe
    }));
}

// Дата доби в Києві: ключі фактичного графіка — unix-час початку доби.
const kyivDate = (sec) => new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Kyiv' }).format(new Date(Number(sec) * 1000));

/**
 * Фактичний графік на сьогодні й завтра (`DisconSchedule.fact`).
 *
 * `preset` — це лише тижневий шаблон «можливих» відключень. Коли діють
 * погодинні графіки, ДТЕК показує мешканцям саме `fact`: які години
 * сьогодні й завтра без світла для кожної черги. Без нього застосунок
 * показував шаблон і розходився з сайтом ДТЕК.
 * @returns {{updated: string, today: string, days: Object}|null}
 *   days: { 'GPV3.1': { '2026-10-17': [ {from,to,hours,maybe} ], ... } }
 */
function parseFact(html) {
    return readFact(extractAssignment(html, 'fact'));
}

function readFact(fact) {
    if (!fact || !fact.data || typeof fact.data !== 'object') return null;
    const days = {};
    for (const [stamp, groups] of Object.entries(fact.data)) {
        if (!/^\d+$/.test(stamp) || !groups || typeof groups !== 'object') continue;
        const date = kyivDate(stamp);
        for (const [group, hours] of Object.entries(groups)) {
            (days[group] ||= {})[date] = daySlots(hours || {});
        }
    }
    return {
        updated: String(fact.update || ''),
        today: /^\d+$/.test(String(fact.today || '')) ? kyivDate(fact.today) : '',
        days
    };
}

/**
 * @param {string} html сторінка графіків ДТЕК
 * @returns {{groups: string[], names: Object, week: Object, updatedText: string}|null}
 *   week: { 'GPV3.1': { '1': [ {from,to,hours,maybe} ], ... '7': [...] }, ... }
 *   Ключ дня — 1 (понеділок) … 7 (неділя), як у самого ДТЕК.
 */
function parseSchedule(html) {
    return readSchedule(extractAssignment(html, 'preset'), extractAssignment(html, 'fact'));
}

/** Те саме з дзеркала: там preset і fact лежать готовим JSON. */
function parseMirror(text) {
    try {
        const { preset, fact } = JSON.parse(text);
        return readSchedule(preset, fact);
    } catch { return null; }
}

function readSchedule(preset, rawFact) {
    const fact = readFact(rawFact);
    if ((!preset || !preset.data) && !fact) return null;

    const week = {};
    const totals = {};
    for (const [group, days] of Object.entries(preset?.data || {})) {
        week[group] = {};
        let sum = 0;
        for (let d = 1; d <= 7; d++) {
            const slots = daySlots(days[String(d)] || {});
            week[group][String(d)] = slots;
            sum += slots.reduce((s, x) => s + x.hours, 0);
        }
        totals[group] = +sum.toFixed(2);
    }

    return {
        groups: [...new Set([...Object.keys(week), ...Object.keys(fact?.days || {})])].sort(),
        names: preset?.sch_names || {},
        week,
        totals,
        fact,
        updatedText: fact?.updated || preset?.updateFact || ''
    };
}

// «24.12.2026 21:27» → «202612242127»: рядки порівнюються як дати.
const updateStamp = (text) => {
    const m = String(text || '').match(/(\d{1,2})\.(\d{1,2})\.(\d{4})\s+(\d{1,2}):(\d{2})/);
    return m ? [m[3], m[2], m[1], m[4], m[5]].map(v => v.padStart(2, '0')).join('') : '';
};

async function download(fetchFn, url, headers, attempts) {
    for (let attempt = 1; ; attempt++) {
        try {
            const res = await fetchFn(url, { signal: AbortSignal.timeout(12000), headers });
            if (!res.ok) throw new Error(`відповідь ${res.status}`);
            return await res.text();
        } catch (error) {
            if (attempt >= attempts) throw error;
            await new Promise(resolve => setTimeout(resolve, attempt * 500));
        }
    }
}

/**
 * Найсвіжіший графік черги: питаємо і сайт ДТЕК, і дзеркало, беремо той,
 * який ДТЕК оновив пізніше. Помилка — лише коли не дали обидва.
 * @returns {Promise<{parsed: Object, source: string, problems: string[]}>}
 */
async function loadSchedule(group, fetchFn = fetch) {
    const fromSite = async () => {
        // Як звичайний браузер: на «машинний» запит сайт може віддати сторінку без графіка.
        const html = await download(fetchFn, URL_SHUTDOWNS, {
            'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36',
            'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
            'Accept-Language': 'uk-UA,uk;q=0.9,en;q=0.6',
            'Cache-Control': 'no-cache'
        }, 2);
        const parsed = parseSchedule(html);
        if (parsed) return parsed;
        // Заголовок сторінки одразу видає захист від ботів чи зміну сайту.
        const title = (html.match(/<title[^>]*>([^<]*)<\/title>/i)?.[1] || '').trim().slice(0, 80);
        throw new Error(`немає графіка${title ? ` (сторінка «${title}»)` : ''}, ${html.length} байт`);
    };
    const fromMirror = async () => {
        const parsed = parseMirror(await download(fetchFn, URL_MIRROR, { 'Cache-Control': 'no-cache' }, 2));
        if (!parsed) throw new Error('немає графіка');
        return parsed;
    };
    const sources = [['ДТЕК', URL_SHUTDOWNS, fromSite], ['дзеркало', URL_MIRROR, fromMirror]];
    const problems = [], found = [];
    await Promise.all(sources.map(async ([name, source, load], order) => {
        try {
            const parsed = await load();
            if (!parsed.groups.includes(group)) throw new Error(`черги ${group} немає у графіку`);
            found.push({ parsed, source, order, stamp: updateStamp(parsed.updatedText) });
        } catch (error) { problems.push(`${name}: ${error.message}`); }
    }));
    if (!found.length) throw new Error(problems.join('; '));
    found.sort((a, b) => b.stamp.localeCompare(a.stamp) || a.order - b.order);
    return { parsed: found[0].parsed, source: found[0].source, problems };
}

// Порівнюємо лише точні відключення: «можливі» на циферблаті не є зміною.
const exactKey = (slots) => (slots || []).filter(s => !s.maybe).map(s => `${s.from}-${s.to}`).join(',');

/**
 * Попередні графіки тих діб, які ДТЕК змінив, — щоб застосунок показав,
 * що додано й що скасовано. Зберігається остання зміна: наступні
 * оновлення без змін її не стирають. Інша черга — порівнювати нема з чим.
 * @param {Object|undefined} stored документ status/schedule до оновлення
 * @returns {Object} { '2026-10-17': [ {from,to,hours,maybe} ] }
 */
function previousDays(stored, group, days) {
    const previous = {};
    if (!stored || stored.group !== group) return previous;
    for (const [date, slots] of Object.entries(days || {})) {
        const before = stored.days?.[date];
        const kept = before && exactKey(before) !== exactKey(slots) ? before : stored.previous?.[date];
        if (kept) previous[date] = kept;
    }
    return previous;
}

module.exports = { loadSchedule, parseMirror, previousDays, URL_SHUTDOWNS, URL_MIRROR, STATES, parseSchedule, parseFact, daySlots, extractAssignment, kyivDate };
