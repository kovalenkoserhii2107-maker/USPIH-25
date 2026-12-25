// ============================================================
// Графік відключень на добу — 24-годинний циферблат.
//
// Перенесено з Telegram-бота LightOff (lightoff/render_dial.py і sun.py):
// темні дуги — відключення, біле — світло є, всередині — небо за
// справжнім сходом і заходом сонця, унизу — інтервали. Якщо графік
// змінився, додані години заштриховані й позначені «+», скасовані —
// бліде штрихування й закреслена картка.
//
// Модуль нічого не імпортує: лише перетворює дані на розмітку.
// Доба — рядок із 48 півгодин: '0' світло є, '1' відключення,
// '2' можливе відключення.
// ============================================================

const ON = '0', OFF = '1', MAYBE = '2';

const C = {
    bg: '#F4F5F7', ink: '#151A23', sub: '#2E3A4E', grid: '#FFFFFF', line: '#C3CBD8', lineStrong: '#98A3B6',
    block: '#1F242D', bar: '#C41E1E', pill: '#33405A', pillText: '#E8ECF2', good: '#1E8E4E',
    stripe: '#4B5670', removedHatch: '#D3D9E2',
    maybe: '#A3B0C4', past: '#E6E9EE', now: '#0B63E0', pastText: '#8791A2', pastPill: '#7C8697'
};

const DAYS = ['Неділя', 'Понеділок', 'Вівторок', 'Середа', 'Четвер', 'Пʼятниця', 'Субота'];
const MONTHS = ['січня', 'лютого', 'березня', 'квітня', 'травня', 'червня',
    'липня', 'серпня', 'вересня', 'жовтня', 'листопада', 'грудня'];

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

// ---------- дані ----------
const toHalf = (hhmm) => {
    const [h, m] = String(hhmm).split(':').map(Number);
    return Math.max(0, Math.min(48, h * 2 + (m >= 30 ? 1 : 0)));
};

/** Відрізки застосунку [{from, to, maybe}] → 48 півгодин. */
export function halfHours(slots) {
    const day = Array(48).fill(ON);
    for (const s of slots || []) {
        for (let k = toHalf(s.from); k < toHalf(s.to); k++) {
            if (day[k] !== OFF) day[k] = s.maybe ? MAYBE : OFF;
        }
    }
    return day.join('');
}

/** Відрізки підряд, де flags[k] істинне. */
function runs(flags) {
    const out = [];
    let start = null;
    for (let k = 0; k <= flags.length; k++) {
        if (flags[k] && start === null) start = k;
        else if (!flags[k] && start !== null) { out.push([start, k]); start = null; }
    }
    return out;
}

/** Однакові півгодини підряд, зокрема через північ. */
function segments(day) {
    const segs = [];
    [...day].forEach((kind, k) => {
        const last = segs[segs.length - 1];
        if (last && last[0] === kind) last[2] = k + 1;
        else segs.push([kind, k, k + 1]);
    });
    if (segs.length > 1 && segs[0][0] === segs[segs.length - 1][0]) {
        segs[segs.length - 1][2] = 48 + segs[0][2];
        segs.shift();
    }
    return segs;
}

const hhmm = (min) => `${String(Math.floor(min / 60)).padStart(2, '0')}:${String(min % 60).padStart(2, '0')}`;
const clock = (half) => hhmm(half * 30);
const hours = (halves) => String(halves / 2);

/** 1 година, 2–4 години, 5–20 годин, 10.5 години. */
export function hoursWord(value) {
    if (value !== Math.trunc(value)) return 'години';
    if (value % 10 === 1 && value % 100 !== 11) return 'година';
    if ([2, 3, 4].includes(value % 10) && ![12, 13, 14].includes(value % 100)) return 'години';
    return 'годин';
}

/**
 * Що показати на добу: інтервали, скасоване й додане проти попереднього
 * графіка. previousSlots === undefined — порівнювати нема з чим.
 */
export function dayPlan(slots, previousSlots) {
    const day = halfHours(slots);
    const old = previousSlots ? halfHours(previousSlots) : null;
    const added = [...day].map((v, k) => Boolean(old) && v === OFF && old[k] !== OFF);
    const removed = [...day].map((v, k) => Boolean(old) && v !== OFF && old[k] === OFF);
    const cards = [
        ...runs([...day].map(v => v === OFF)).map(([a, b]) => ({ a, b, kind: 'off', added: added.slice(a, b).filter(Boolean).length })),
        ...runs([...day].map(v => v === MAYBE)).map(([a, b]) => ({ a, b, kind: 'maybe', added: 0 })),
        ...runs(removed).map(([a, b]) => ({ a, b, kind: 'gone', added: 0 }))
    ].sort((x, y) => x.a - y.a);
    const off = [...day].filter(v => v === OFF).length;
    const maybe = [...day].filter(v => v === MAYBE).length;
    const wasOff = old ? [...old].filter(v => v === OFF).length : off;
    return {
        day, cards, off, maybe, on: [...day].filter(v => v === ON).length, delta: off - wasOff,
        addedRuns: runs(added), removedRuns: runs(removed)
    };
}

// ---------- сонце (формули NOAA, точність близько хвилини) ----------
const ODESA = [46.48, 30.73];

function kyivOffsetHours(dateKey) {
    const noon = new Date(`${dateKey}T12:00:00Z`);
    const hour = Number(new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/Kyiv', hour: '2-digit', hourCycle: 'h23' }).format(noon));
    return hour - 12;
}

/** Функція годин доби (0..24) → 1 удень, 0 уночі, плавно в сутінках. */
export function dayWeight(dateKey, [lat, lon] = ODESA) {
    const [y, m, d] = dateKey.split('-').map(Number);
    const n = (Date.UTC(y, m - 1, d) - Date.UTC(y, 0, 0)) / 86400000;
    const offset = kyivOffsetHours(dateKey);
    const rad = Math.PI / 180;
    return (hour) => {
        const utc = (hour % 24) - offset;
        const g = 2 * Math.PI / 365 * (n - 1 + (utc - 12) / 24);
        const eqtime = 229.18 * (0.000075 + 0.001868 * Math.cos(g) - 0.032077 * Math.sin(g)
            - 0.014615 * Math.cos(2 * g) - 0.040849 * Math.sin(2 * g));
        const decl = 0.006918 - 0.399912 * Math.cos(g) + 0.070257 * Math.sin(g) - 0.006758 * Math.cos(2 * g)
            + 0.000907 * Math.sin(2 * g) - 0.002697 * Math.cos(3 * g) + 0.00148 * Math.sin(3 * g);
        const ha = ((utc * 60 + eqtime + 4 * lon) / 4 - 180) * rad;
        const sinAlt = Math.sin(lat * rad) * Math.sin(decl) + Math.cos(lat * rad) * Math.cos(decl) * Math.cos(ha);
        const alt = Math.asin(Math.max(-1, Math.min(1, sinAlt))) / rad;
        const t = Math.max(0, Math.min(1, (alt + 10) / 14));
        return t * t * (3 - 2 * t);
    };
}

// ніч → захід/світанок → день
function skyColor(w) {
    const [a, b, t] = w < 0.5
        ? [[40, 56, 132], [236, 98, 70], w * 2]
        : [[236, 98, 70], [255, 182, 24], w * 2 - 1];
    return `rgb(${a.map((v, i) => Math.round(v + (b[i] - v) * t)).join(',')})`;
}

// ---------- циферблат ----------
const R_OUT = 352, R_IN = 260, R_MID = 306, BAR = 10;
const INNER = R_IN - 4, FADE = 84;

const round = (v) => Math.round(v * 10) / 10;
// Кут у градусах від верху (00:00) за годинниковою стрілкою.
const at = (r, deg) => [round(r * Math.sin(deg * Math.PI / 180)), round(-r * Math.cos(deg * Math.PI / 180))];

function sector(r0, r1, a0, a1) {
    if (a1 - a0 >= 359.9) return sector(r0, r1, 0, 180) + sector(r0, r1, 180, 359.89);
    const large = a1 - a0 > 180 ? 1 : 0;
    const [x0, y0] = at(r1, a0), [x1, y1] = at(r1, a1), [x2, y2] = at(r0, a1), [x3, y3] = at(r0, a0);
    return `M${x0} ${y0}A${r1} ${r1} 0 ${large} 1 ${x1} ${y1}L${x2} ${y2}A${r0} ${r0} 0 ${large} 0 ${x3} ${y3}Z`;
}
const angularDistance = (a, b) => { const x = Math.abs(a - b) % 360; return Math.min(x, 360 - x); };

/** Плашки з точним часом початку й кінця кожного відключення (kind — точного чи можливого). */
function timeMarks(day, wanted, now) {
    const marks = [];
    for (const [kind, a, b] of segments(day)) {
        if (kind !== wanted || b - a >= 48) continue;
        marks.push({ deg: (a * 7.5) % 360, label: clock(a % 48), start: true });
        marks.push({ deg: (b * 7.5) % 360, label: clock(b === 48 ? 48 : b % 48), start: false });
    }
    if (now !== null) marks.push({ deg: now / 4, label: hhmm(now), now: true });
    marks.sort((x, y) => ((x.deg + 270) % 360) - ((y.deg + 270) % 360));
    const levels = [];
    for (const mark of marks) {
        let level = 0;
        // «Зараз» завжди біля самого кільця, сусідні плашки відступають на рівень.
        if (!mark.now) {
            const taken = l => (l < levels.length && angularDistance(mark.deg, levels[l]) < 18) || (l === 0 && now !== null && angularDistance(mark.deg, now / 4) < 18);
            while (taken(level)) level++;
            levels[level] = mark.deg;
        }
        mark.halfW = 54;
        mark.halfH = 22;
        const s = Math.abs(Math.sin(mark.deg * Math.PI / 180)), c = Math.abs(Math.cos(mark.deg * Math.PI / 180));
        mark.r = R_OUT + 12 + s * mark.halfW + c * mark.halfH + level * 52;
        [mark.x, mark.y] = at(mark.r, mark.deg);
    }
    return marks;
}

/**
 * Небо доби: ніч, світанок і день по колу, до центру зникає. Градієнтом CSS,
 * а не секторами SVG: між сусідніми секторами Safari лишав помітні смуги.
 */
function skyBackground(dateKey) {
    const weight = dayWeight(dateKey);
    const sky = Array.from({ length: 97 }, (_, k) => `${skyColor(weight(k / 4))} ${k * 3.75}deg`);
    const fade = [0, .25, .5, .75, 1].map(t => `rgba(244,245,247,${round((1 - t ** 1.15) * 100) / 100}) ${round((INNER - FADE + FADE * t) / INNER * 100)}%`);
    return `radial-gradient(closest-side,${fade.join(',')}),conic-gradient(${sky.join(',')})`;
}

let dialSeq = 0;

function dialSvg(dateKey, plan, now) {
    const id = `dial${++dialSeq}`;
    const nowDeg = now === null ? null : now / 4;
    const marks = timeMarks(plan.day, plan.off ? OFF : MAYBE, now);
    const parts = [];
    const text = (x, y, value, size, fill, w = 700) =>
        `<text x="${x}" y="${y}" font-size="${size}" font-weight="${w}" fill="${fill}" text-anchor="middle" dominant-baseline="central">${value}</text>`;

    const stripes = (name, bg, color, width, step) =>
        `<pattern id="${id}-${name}" patternUnits="userSpaceOnUse" width="${step}" height="${step}" patternTransform="rotate(45)">`
        + `<rect width="${step}" height="${step}" fill="${bg}"/><rect width="${width}" height="${step}" fill="${color}"/></pattern>`;
    // Тінь на годинах, що минули: на кільці повна, до центру зникає.
    parts.push(`<defs>${stripes('added', C.block, C.stripe, 6, 18)}${stripes('removed', C.grid, C.removedHatch, 4, 16)}`
        + `<radialGradient id="${id}-past" gradientUnits="userSpaceOnUse" cx="0" cy="0" r="${R_OUT}">`
        + `<stop offset="${round((INNER - FADE) / R_OUT * 1000) / 1000}" stop-color="${C.past}" stop-opacity="0"/>`
        + `<stop offset="${round((INNER - FADE / 2) / R_OUT * 1000) / 1000}" stop-color="${C.past}" stop-opacity=".66"/></radialGradient></defs>`);

    // біла доріжка з рамкою
    parts.push(`<circle r="${R_MID}" fill="none" stroke="${C.grid}" stroke-width="${R_OUT - R_IN + 4}"/><circle r="${R_OUT + 1}" fill="none" stroke="${C.lineStrong}" stroke-width="2"/>`);
    for (const [a, b] of plan.removedRuns) parts.push(`<path d="${sector(R_IN, R_OUT, a * 7.5, b * 7.5)}" fill="url(#${id}-removed)"/>`);

    // відключення: темна дуга з червоною смугою по внутрішньому краю
    const segs = segments(plan.day);
    for (const [kind, a, b] of segs) {
        if (kind === ON) continue;
        const [a0, a1] = segs.length === 1 ? [0, 360] : [a * 7.5, b * 7.5];
        if (kind === MAYBE) {
            parts.push(`<path data-kind="maybe" d="${sector(R_IN, R_OUT, a0, a1)}" fill="${C.maybe}"/>`);
            continue;
        }
        parts.push(`<path data-kind="off" d="${sector(R_IN, R_OUT, a0, a1)}" fill="${C.block}"/>`);
        parts.push(`<path d="${sector(R_IN, R_IN + BAR, a0, a1)}" fill="${C.bar}"/>`);
    }
    for (const [a, b] of plan.addedRuns) parts.push(`<path data-kind="added" d="${sector(R_IN + BAR, R_OUT, a * 7.5, b * 7.5)}" fill="url(#${id}-added)"/>`);

    // годинні поділки
    for (let h = 0; h < 24; h++) {
        const [x1, y1] = at(R_IN + 1, h * 15), [x2, y2] = at(R_OUT - 1, h * 15);
        const major = h % 6 === 0;
        parts.push(`<line x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}" stroke="${major ? C.lineStrong : C.line}" stroke-width="${major ? 3 : 2}"/>`);
    }
    for (const [a, b] of plan.addedRuns) {
        const [x, y] = at(R_MID + 2, (a + b) / 2 * 7.5);
        parts.push(`<circle cx="${x}" cy="${y}" r="18" fill="${C.block}"/><path d="M${x - 10} ${y}H${x + 10}M${x} ${y - 10}V${y + 10}" stroke="#fff" stroke-width="4"/>`);
    }

    parts.push(`<circle r="${INNER + 1}" fill="none" stroke="${C.lineStrong}" stroke-width="2"/>`);

    if (now) parts.push(`<path data-kind="past" d="${sector(0, R_OUT, 0, nowDeg)}" fill="url(#${id}-past)"/>`);

    // підписи годин, крім тих, де стоїть плашка з точним часом
    let left = -(R_OUT + 74), right = R_OUT + 74, top = -(R_OUT + 74), bottom = R_OUT + 74;
    for (let h = 0; h < 24; h++) {
        if (marks.some(m => angularDistance(h * 15, m.deg) < 12)) continue;
        const major = h % 6 === 0;
        const [x, y] = at(R_OUT + (major ? 42 : 36), h * 15);
        parts.push(text(x, y, String(h).padStart(2, '0'), major ? 38 : 31, now !== null && h * 15 < nowDeg ? C.pastText : major ? C.ink : C.sub, major ? 800 : 700));
    }
    const pills = [];
    for (const m of marks) {
        const past = now !== null && !m.now && m.deg < nowDeg && m.label !== '24:00';
        const [x1, y1] = at(m.now ? INNER - 20 : R_OUT - 14, m.deg), [x2, y2] = at(m.r - 10, m.deg);
        const line = (color, width) => `<line x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}" stroke="${color}" stroke-width="${width}" stroke-linecap="${m.now ? 'round' : 'butt'}"/>`;
        // Стрілка «зараз» — з білою облямівкою, щоб читалась і на темній дузі.
        parts.push(m.now
            ? `<g data-kind="now">${line('#fff', 13)}${line(C.now, 7)}<circle cx="${x1}" cy="${y1}" r="11" fill="${C.now}" stroke="#fff" stroke-width="4"/></g>`
            : `<g${past ? ' opacity=".45"' : ''}>${line(C.bar, 4)}</g>`);
        pills.push(`<rect x="${round(m.x - m.halfW)}" y="${round(m.y - m.halfH)}" width="${m.halfW * 2}" height="${m.halfH * 2}" rx="${m.halfH}" fill="${m.now ? C.now : past ? C.pastPill : m.start ? C.block : C.pill}"/>`
            + `${text(m.x, m.y, m.label, 31, m.now || m.start || past ? '#FFFFFF' : C.pillText, 800)}`);
        left = Math.min(left, m.x - m.halfW - 4);
        right = Math.max(right, m.x + m.halfW + 4);
        top = Math.min(top, m.y - m.halfH - 4);
        bottom = Math.max(bottom, m.y + m.halfH + 4);
    }
    parts.push(...pills);

    // центр
    const off = plan.off / 2;
    if (!plan.off && plan.maybe) {
        parts.push(text(0, -112, 'можливо', 38, C.sub), text(0, -74, 'без світла', 38, C.sub),
            text(0, 16, hours(plan.maybe), 140, C.ink, 800), text(0, 106, hoursWord(plan.maybe / 2), 38, C.sub));
    } else if (plan.off) {
        parts.push(text(0, -100, 'без світла', 38, C.sub), text(0, 0, hours(plan.off), 150, C.ink, 800), text(0, 96, hoursWord(off), 38, C.sub));
    } else {
        parts.push(text(0, -30, 'Світло', 76, C.good, 800), text(0, 50, 'весь день', 58, C.ink, 800));
    }
    if (plan.delta) {
        parts.push(text(0, plan.off ? 152 : 122, `на ${hours(Math.abs(plan.delta))} год ${plan.delta > 0 ? 'більше' : 'менше'}`, 32, C.sub));
    } else if (plan.off) {
        parts.push(text(0, 152, `${hours(plan.on)} год зі світлом`, 30, C.sub, 500));
    }

    const half = Math.max(-left, right);
    const label = !plan.off && plan.maybe ? `Можливі відключення: ${plan.cards.filter(c => c.kind === 'maybe').map(c => `з ${clock(c.a)} до ${clock(c.b)}`).join(', ')}` : plan.off
        ? `Без світла ${hours(plan.off)} ${hoursWord(off)}: ${plan.cards.filter(c => c.kind === 'off').map(c => `з ${clock(c.a)} до ${clock(c.b)}`).join(', ')}`
        : 'Відключень не заплановано';
    const w = half * 2, h = bottom - top, pct = v => `${round(v * 1000) / 10}%`;
    return `<div class="outage-face"><div class="outage-sky" style="left:${pct((half - INNER) / w)};top:${pct((-top - INNER) / h)};width:${pct(2 * INNER / w)};height:${pct(2 * INNER / h)};background:${skyBackground(dateKey)}"></div>`
        + `<svg class="outage-svg" viewBox="${round(-half)} ${round(top)} ${round(w)} ${round(h)}" role="img" aria-label="${now === null ? '' : `Зараз ${hhmm(now)}. `}${label}">${parts.join('')}</svg></div>`;
}

function cardHtml(card, now) {
    const time = `${clock(card.a)} – ${clock(card.b)}`;
    if (card.kind === 'gone') return `<li class="outage-iv is-gone"><s>${time}</s><span>скасовано</span></li>`;
    const past = now !== null && card.b * 30 <= now;
    const current = now !== null && !past && card.a * 30 <= now;
    const tag = current ? '<em class="is-now">зараз</em>'
        : card.added ? `<em>+${card.added < card.b - card.a ? `${hours(card.added)} год` : 'нове'}</em>` : '';
    return `<li class="outage-iv${card.kind === 'maybe' ? ' is-maybe' : ''}${past ? ' is-past' : ''}"><b>${time}</b>`
        + `<span>${past ? 'минуло' : `${hours(card.b - card.a)} год`}</span>${tag}</li>`;
}

/**
 * Картка однієї доби.
 * @param {{dateKey:string, queue:string, slots:Array, previous?:Array, updated?:string, now?:number}} o
 *   now — хвилини від півночі за Києвом, лише для сьогоднішньої доби.
 */
export function dialHtml({ dateKey, queue, slots, previous, updated, now = null }) {
    const plan = dayPlan(slots, previous);
    const noon = new Date(`${dateKey}T12:00:00Z`);
    const changed = plan.addedRuns.length || plan.removedRuns.length;
    return `<div class="outage-card">
        <div class="outage-head">
            <div><b>${DAYS[noon.getUTCDay()]}</b><span>${noon.getUTCDate()} ${MONTHS[noon.getUTCMonth()]}</span></div>
            ${queue ? `<span class="outage-queue">${esc(queue)}</span>` : ''}
        </div>
        ${dialSvg(dateKey, plan, now)}
        ${plan.cards.length
            ? `<ul class="outage-list">${plan.cards.map(card => cardHtml(card, now)).join('')}</ul>`
            : '<p class="outage-clear">Відключень не заплановано</p>'}
        ${changed ? `<div class="outage-legend">${plan.addedRuns.length ? '<span class="k-added">додано</span>' : ''}${plan.removedRuns.length ? '<span class="k-gone">скасовано</span>' : ''}</div>` : ''}
        <div class="outage-foot">
            <span>${updated ? `Оновлено ДТЕК: ${esc(updated)}` : ''}</span>
            <div class="outage-legend"><span class="k-on">світло є</span>${plan.off || !plan.maybe ? '<span class="k-off">відключення</span>' : ''}${plan.maybe ? '<span class="k-maybe">можливе відключення</span>' : ''}${now ? '<span class="k-past">минуло</span>' : ''}</div>
        </div>
    </div>`;
}
