'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { daySlots, extractAssignment } = require('./dtek');

test('сусідні півгодини графіка обʼєднуються', () => {
    assert.deepEqual(daySlots({ '18': 'second', '19': 'no' }), [
        { from: '17:30', to: '19:00', hours: 1.5, maybe: false }
    ]);
});

test('JSON ДТЕК читається з присвоєння без регулярного виразу', () => {
    const html = '<script>DisconSchedule.preset = {"data":{"G":{"1":{}}}};</script>';
    assert.deepEqual(extractAssignment(html, 'preset').data.G['1'], {});
});

test('фактичний графік: дні за київською датою, черга з половинками', () => {
    // 17.10.2026 00:00 за Києвом (UTC+3) = 16.10.2026 21:00 UTC
    const today = Date.UTC(2026, 9, 16, 21) / 1000, tomorrow = today + 86400;
    const hours = (map) => Object.fromEntries(Array.from({ length: 24 }, (_, i) => [String(i + 1), map[i + 1] || 'yes']));
    const html = `<script>DisconSchedule.preset = {"data":{"GPV3.1":{"6":{"1":"no"}}},"updateFact":"старе"};
        DisconSchedule.fact = ${JSON.stringify({ data: {
            [today]: { 'GPV3.1': hours({ 11: 'no', 12: 'no' }), 'GPV3.2': hours({}) },
            [tomorrow]: { 'GPV3.1': hours({ 8: 'second', 9: 'no' }) } }, update: '17.10.2026 09:54', today })};</script>`;
    const { parseSchedule } = require('./dtek');
    const parsed = parseSchedule(html);
    assert.equal(parsed.fact.today, '2026-10-17');
    assert.equal(parsed.updatedText, '17.10.2026 09:54');
    assert.deepEqual(parsed.fact.days['GPV3.1']['2026-10-17'], [{ from: '10:00', to: '12:00', hours: 2, maybe: false }]);
    assert.deepEqual(parsed.fact.days['GPV3.1']['2026-10-18'], [{ from: '07:30', to: '09:00', hours: 1.5, maybe: false }]);
    assert.deepEqual(parsed.fact.days['GPV3.2']['2026-10-17'], []);
    // тижневий шаблон лишається довідкою
    assert.deepEqual(parsed.week['GPV3.1']['6'], [{ from: '00:00', to: '01:00', hours: 1, maybe: false }]);
});

test('сторінка лише з фактичним графіком теж читається', () => {
    const html = `DisconSchedule.fact = {"data":{"1792184400":{"GPV1.1":{"1":"no"}}},"update":"x","today":1792184400};`;
    const { parseSchedule } = require('./dtek');
    const parsed = parseSchedule(html);
    assert.ok(parsed);
    assert.deepEqual(parsed.groups, ['GPV1.1']);
});

test('попередній графік лишається до наступної зміни', () => {
    const { previousDays } = require('./dtek');
    const iv = (from, to, maybe = false) => ({ from, to, maybe });
    const old = { group: 'GPV3.1', days: { d1: [iv('10:00', '12:00')], d2: [] } };
    // змінилась тільки перша доба
    const first = previousDays(old, 'GPV3.1', { d1: [iv('10:00', '13:00')], d2: [] });
    assert.deepEqual(first, { d1: [iv('10:00', '12:00')] });
    // наступне оновлення без змін позначку не стирає
    const stored = { group: 'GPV3.1', days: { d1: [iv('10:00', '13:00')] }, previous: first };
    assert.deepEqual(previousDays(stored, 'GPV3.1', { d1: [iv('10:00', '13:00')] }), first);
    // повернення до старого — теж зміна: порівнюємо з останнім графіком
    assert.deepEqual(previousDays(stored, 'GPV3.1', { d1: [iv('10:00', '12:00')] }), { d1: [iv('10:00', '13:00')] });
    // інша черга або перший запис — порівнювати нема з чим
    assert.deepEqual(previousDays(stored, 'GPV1.1', { d1: [] }), {});
    assert.deepEqual(previousDays(undefined, 'GPV3.1', { d1: [] }), {});
    // «можливі» відключення зміною не вважаються
    assert.deepEqual(previousDays({ group: 'G', days: { d1: [iv('01:00', '02:00', true)] } }, 'G', { d1: [] }), {});
});
