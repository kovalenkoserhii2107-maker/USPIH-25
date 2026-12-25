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
    const fact = extractAssignment(html, 'fact');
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
    const preset = extractAssignment(html, 'preset');
    const fact = parseFact(html);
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

module.exports = { previousDays, URL_SHUTDOWNS, STATES, parseSchedule, parseFact, daySlots, extractAssignment, kyivDate };
