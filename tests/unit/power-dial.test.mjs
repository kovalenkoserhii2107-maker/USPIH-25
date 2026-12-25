import test from 'node:test';
import assert from 'node:assert/strict';
import { dayPlan, dayWeight, dialHtml, halfHours, hoursWord } from '../../js/power-dial.js';

const iv = (from, to, maybe = false) => ({ from, to, maybe });

test('відрізки ДТЕК стають 48 півгодинами, до 24:00 включно', () => {
    const day = halfHours([iv('00:00', '00:30'), iv('22:30', '24:00')]);
    assert.equal(day.length, 48);
    assert.equal(day, '1' + '0'.repeat(44) + '111');
});

test('зміни графіка: додане, скасоване й різниця в годинах', () => {
    const plan = dayPlan([iv('08:00', '13:00'), iv('19:00', '22:00')], [iv('08:00', '11:30'), iv('15:00', '18:30')]);
    assert.equal(plan.off, 16);
    assert.equal(plan.delta, 2);
    assert.deepEqual(plan.cards.map(c => [c.kind, c.a, c.b, c.added]), [['off', 16, 26, 3], ['gone', 30, 37, 0], ['off', 38, 44, 6]]);
});

test('без попереднього графіка нічого не позначено як зміну', () => {
    const plan = dayPlan([iv('08:00', '10:00')]);
    assert.equal(plan.delta, 0);
    assert.deepEqual(plan.addedRuns, []);
    assert.deepEqual(plan.removedRuns, []);
});

test('українські форми слова «година»', () => {
    assert.deepEqual([1, 2, 5, 11, 21, 10.5].map(hoursWord), ['година', 'години', 'годин', 'годин', 'година', 'години']);
});

test('день і ніч у центрі — за сонцем Одеси', () => {
    const winter = dayWeight('2026-12-21'), summer = dayWeight('2026-06-21');
    assert.equal(winter(12), 1);
    assert.equal(winter(0), 0);
    assert.ok(winter(5) < summer(5), 'влітку о пʼятій уже світліше');
});

test('картка доби: інтервали, порожній день і екранування', () => {
    const html = dialHtml({ dateKey: '2026-12-15', queue: '<Черга>', slots: [iv('01:00', '04:30')], updated: '14.12.2026 21:40' });
    assert.match(html, /Вівторок/);
    assert.match(html, /15 грудня/);
    assert.match(html, /01:00 – 04:30/);
    assert.match(html, /3\.5 год</);
    assert.match(html, /&lt;Черга&gt;/);
    assert.doesNotMatch(html, /<Черга>|NaN|undefined/);
    const clear = dialHtml({ dateKey: '2026-12-15', queue: '', slots: [] });
    assert.match(clear, /Відключень не заплановано/);
    assert.match(clear, /весь день/);
});

test('лише можливі відключення: не «світло весь день» і не точні години', () => {
    const html = dialHtml({ dateKey: '2026-12-25', queue: 'Черга 3.1', slots: [iv('01:00', '08:00', true), iv('22:00', '24:00', true)] });
    assert.doesNotMatch(html, /весь день|Відключень не заплановано|data-kind="off"|k-off/);
    assert.match(html, /можливе відключення/);
    assert.match(html, />9</);
});

test('стрілка «зараз»: минуле в тіні, поточне відключення позначене', () => {
    const day = { dateKey: '2026-12-25', queue: 'Черга 3.1', slots: [iv('01:00', '08:00'), iv('11:30', '18:30'), iv('22:00', '24:00')] };
    const html = dialHtml({ ...day, now: 12 * 60 + 16 });
    assert.match(html, /data-kind="now"/);
    assert.match(html, /data-kind="past"/);
    assert.match(html, />12:16</);
    assert.match(html, /is-past"><b>01:00 – 08:00<\/b><span>минуло/);
    assert.match(html, /<b>11:30 – 18:30<\/b><span>7 год<\/span><em class="is-now">зараз/);
    assert.equal(html.match(/is-past/g).length, 1);
    assert.doesNotMatch(html, /NaN|undefined/);
    // завтра й опівночі тіні немає
    assert.doesNotMatch(dialHtml(day), /data-kind="(now|past)"|минуло|зараз/);
    const midnight = dialHtml({ ...day, now: 0 });
    assert.match(midnight, />00:00</);
    assert.doesNotMatch(midnight, /data-kind="past"|NaN/);
});
