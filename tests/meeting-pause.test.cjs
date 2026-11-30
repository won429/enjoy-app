const { test, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const records = require('../meeting-records.js');
const benefits = require('../meeting-benefits.js');
const pause = require('../meeting-pause.js');

const app = fs.readFileSync(path.join(__dirname, '../index.html'), 'utf8');
const slice = (from, to) => { const a = app.indexOf(from); return app.slice(a, app.indexOf(to, a)); };
const window = { EnjoyMeetingRecords: records, EnjoyDuesPause: pause };
const context = vm.createContext({ window, Date, Math });
vm.runInContext(slice('window.calculateMemberHistory = function(', 'window.renderMeetingStatus ='), context);
vm.runInContext(slice('function duesDisplayAmounts(', 'window.closeDuesDetail ='), context);

const NAME = '성원제';
const at = (year, month) => new Date(year, month - 1, 15, 12);
// Every month through September 2026 is settled, so only the months under test matter.
function data(months = {}) {
    const rows = {};
    for (let y = 2025, m = 10; y < 2026 || m <= 10; m === 12 ? (y++, m = 1) : m++) {
        rows[`${y}-${m}`] = [{ name: NAME, status: 'paid', amount: y >= 2026 ? 20000 : 15000 }];
    }
    for (const [key, row] of Object.entries(months)) rows[key] = [{ name: NAME, ...row }];
    return { records: rows, exemptions: {} };
}
const unpaid = { status: 'unpaid', amount: 0 };
const paid = amount => ({ status: 'paid', amount });
const historyOf = (source, now) => window.calculateMemberHistory(source, now)[NAME];
const remaining = h => Math.max(0, -h.balanceAfter);

beforeEach(() => pause.reset());

test('the built-in setting pauses from November 2026 with no end month', () => {
    assert.equal(pause.isPaused(2026, 10), false);
    for (const [y, m] of [[2026, 11], [2026, 12], [2027, 1], [2030, 6]]) assert.equal(pause.isPaused(y, m), true);
    assert.deepEqual(pause.describe(pause.periodAt(2026, 12), at(2026, 12)), {
        range: '2026년 11월부터 · 무기한', resume: '다시 시작하는 달은 아직 정해지지 않았어요' });
});

test('a fixed period includes its end month and resumes with the following month', () => {
    assert.equal(pause.set({ periods: [{ start: '2026-11', end: '2027-01' }] }), true);
    assert.equal(pause.isPaused(2027, 1), true);
    assert.equal(pause.isPaused(2027, 2), false);
    const text = pause.describe(pause.periodAt(2026, 12), at(2026, 12));
    assert.equal(text.range, '2026년 11월 ~ 2027년 1월');
    assert.equal(text.resume, '2027년 2월 모임비부터 다시 시작해요');
    assert.equal(pause.describe(pause.periodAt(2026, 12), at(2027, 2)).resume, '2027년 2월 모임비부터 다시 시작했어요');
    pause.set({ periods: [{ start: '2026-12', end: '2026-12' }] });
    const single = pause.describe(pause.periodAt(2026, 12), at(2026, 12));
    assert.equal(single.range, '2026년 12월');
    assert.equal(single.resume, '2027년 1월 모임비부터 다시 시작해요');
});

test('touching periods merge, and an explicit empty list means there is no pause', () => {
    pause.set({ periods: [{ start: '2027-02', end: null }, { start: '2026-11', end: '2027-01' }] });
    assert.deepEqual(pause.periodAt(2027, 5), { start: '2026-11', end: null });
    assert.equal(pause.set({ periods: [] }), true);
    assert.equal(pause.isPaused(2026, 11), false);
});

test('malformed settings are rejected and the last valid setting stays in effect', () => {
    pause.set({ periods: [{ start: '2026-11', end: '2027-01' }] });
    for (const bad of [null, {}, { periods: 'x' }, { periods: [{ start: '2026-13', end: null }] },
        { periods: [{ start: '2026-11-29', end: null }] }, { periods: [{ start: '2027-02', end: '2027-01' }] },
        { periods: [{ start: '2026-11' }] }, { periods: [null] }]) assert.equal(pause.set(bad), false);
    assert.equal(pause.isPaused(2027, 1), true);
    assert.equal(pause.isPaused(2027, 2), false);
});

test('the notice names months only and adds a year only when it differs', () => {
    assert.equal(pause.noticeWhen(pause.periodAt(2026, 12), at(2026, 12)), '11월부터');
    assert.equal(pause.noticeWhen(pause.periodAt(2027, 1), at(2027, 1)), '2026년 11월부터');
    assert.equal(pause.noticeWhen({ start: '2026-11', end: '2027-01' }, at(2026, 12)), '11월부터 2027년 1월까지');
    assert.equal(pause.noticeWhen({ start: '2026-12', end: '2026-12' }, at(2026, 12)), '12월 한 달 동안');
});

test('paused months charge no dues and create no penalty, for any length of pause', () => {
    const h = historyOf(data({ '2026-11': unpaid }), at(2027, 3));
    for (const key of ['2026-11', '2026-12', '2027-1', '2027-2', '2027-3']) {
        assert.equal(h[key].isDuesPaused, true, key);
        assert.equal(h[key].totalOwed, 0, key);
        assert.equal(h[key].penaltyAmount, 0, key);
        assert.equal(h[key].currentDuesPaid, true, key);
    }
    assert.equal(context.duesDisplayAmounts(h['2026-11'], 2026, 11, at(2027, 3)).payableTotal, 0);
});

test('unpaid October dues and the penalty they caused both survive the whole pause', () => {
    const source = data({ '2026-10': unpaid, '2026-11': unpaid });
    const h = historyOf(source, at(2027, 2));
    assert.equal(h['2026-11'].carriedDebt, 20000);
    assert.equal(h['2026-11'].penaltyAmount, 10000);
    for (const key of ['2026-11', '2026-12', '2027-1', '2027-2']) assert.equal(remaining(h[key]), 30000, key);
    assert.equal(benefits.stateFor(source, NAME, window.calculateMemberHistory, at(2027, 2)).remaining, 30000);
});

test('the pause never changes what was owed before it, whatever was paid in its first month', () => {
    for (const amount of [0, 5000, 20000, 25000, 50000]) {
        const source = data({ '2026-10': unpaid, '2026-11': amount ? paid(amount) : unpaid });
        pause.set({ periods: [] });
        const normal = historyOf(source, at(2026, 11))['2026-11'];
        pause.reset();
        const paused = historyOf(source, at(2026, 11))['2026-11'];
        const duesStillOpen = Math.max(0, 20000 - amount);
        assert.equal(remaining(paused), remaining(normal) - duesStillOpen, `paid ${amount}`);
    }
});

test('payments in later paused months reduce old debt in full', () => {
    const source = data({ '2026-10': unpaid, '2026-11': unpaid, '2026-12': paid(10000), '2027-1': paid(20000) });
    const h = historyOf(source, at(2027, 1));
    assert.equal(remaining(h['2026-12']), 20000);
    assert.equal(remaining(h['2027-1']), 0);
});

test('a November payment made before the announcement still reads as November dues', () => {
    const h = historyOf(data({ '2026-11': paid(20000) }), at(2026, 12))['2026-11'];
    assert.equal(h.baseDues, 20000);
    assert.equal(h.balanceAfter, 0);
});

test('a deferred paused month adds nothing, while a deferral from before the pause remains', () => {
    const during = historyOf(data({ '2026-11': { status: 'deferred', amount: 0 } }), at(2026, 12));
    assert.equal(remaining(during['2026-12']), 0);
    const before = historyOf(data({ '2026-10': { status: 'deferred', amount: 0 }, '2026-11': unpaid }), at(2026, 12));
    assert.equal(before['2026-11'].penaltyAmount, 0);
    assert.equal(remaining(before['2026-12']), 20000);
});

test('ending the pause keeps past months excused and charges normally afterwards', () => {
    pause.set({ periods: [{ start: '2026-11', end: '2027-01' }] });
    const h = historyOf(data({ '2026-11': unpaid }), at(2027, 3));
    assert.equal(remaining(h['2027-1']), 0);
    assert.equal(h['2027-2'].penaltyAmount, 0);
    assert.equal(h['2027-2'].totalOwed, 20000);
    assert.equal(h['2027-3'].penaltyAmount, 10000);
    assert.equal(h['2027-3'].totalOwed, 50000);
});

test('the detail list shows the earlier debt and penalty but no new unpaid month', () => {
    const histories = window.calculateMemberHistory(data({ '2026-10': unpaid, '2026-11': unpaid }), at(2026, 12));
    const entries = JSON.parse(JSON.stringify(context.duesArrearsEntries(histories, NAME, 2026, 12)));
    assert.deepEqual(entries.map(e => [e.month, e.newlyUnpaid, e.penaltyAmount]), [[10, 20000, 0], [11, 0, 10000]]);
});

test('a penalty that stays during the pause can still be waived once with a ticket', () => {
    const source = { ...data({ '2026-10': unpaid, '2026-11': unpaid }), exemptions: { [NAME]: 1 } };
    const result = benefits.prepareRedemption(source, NAME, 'uid', window.calculateMemberHistory, at(2026, 12));
    assert.equal(result.monthKey, '2026-11');
    assert.equal(benefits.stateFor(result.data, NAME, window.calculateMemberHistory, at(2026, 12)).remaining, 20000);
});

test('an individually stopped member keeps the existing stopped behaviour', () => {
    const h = historyOf(data({ '2026-11': { status: 'stopped', amount: 0 } }), at(2026, 12))['2026-11'];
    assert.equal(h.isPaymentStopped, true);
    assert.equal(h.isDuesPaused, false);
});
