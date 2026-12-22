// ============================================================
// Співвласники квартири: показ, редагування, документи.
// ============================================================
import { db, storage, session, currentApt } from './firebase.js';
import {
    collection, getDocs, doc, updateDoc, serverTimestamp, writeBatch
} from "https://www.gstatic.com/firebasejs/10.14.1/firebase-firestore.js";
import {
    ref as sRef, uploadBytes, getDownloadURL
} from "https://www.gstatic.com/firebasejs/10.14.1/firebase-storage.js";
import { escapeHtml, getInitials, avatarGradient, avatarColors, toast, confirmDialog,
         promptDialog, setBusy, normName } from './ui.js';
import { renderAttachments, renderFileManager, fileNameFromUrl, fitUploadLimit } from './attachments.js';

const PRESETS = ['1/1', '1/2', '1/3', '1/4', '2/3', '1/5'];

// Кожне кільце має власний <linearGradient>, тож id мусять бути унікальні
// в межах сторінки — інакше всі картки візьмуть барву першої.

function gcd(a, b) { return b ? gcd(b, a % b) : a; }

/** Приймає дріб (1/6) або відсоток (15) і повертає обидва подання. */
export function calculateShares(input) {
    const raw = String(input || '').trim().replace(',', '.');
    if (!raw) return { frac: '', perc: '' };

    if (raw.includes('/')) {
        const [n, d] = raw.split('/').map(v => parseFloat(v));
        if (!n || !d) return { frac: '', perc: '' };
        const divisor = gcd(n, d);
        return { frac: `${n / divisor}/${d / divisor}`, perc: ((n / d) * 100).toFixed(2).replace(/\.00$/, '') };
    }

    const perc = parseFloat(raw);
    if (isNaN(perc) || perc <= 0) return { frac: '', perc: '' };
    const denominator = 10000;
    const numerator = Math.round(perc * 100);
    const divisor = gcd(numerator, denominator);
    return { frac: `${numerator / divisor}/${denominator / divisor}`, perc: String(perc) };
}

// Модуль обслуговує два екрани: кабінет мешканця і редактор правління.
// Різняться вони лише тим, ДЕ малювати і ЧИЮ квартиру правити.
let hostId = 'ownersContainer';
let targetApt = null;                  // null — квартира самого мешканця

const container = () => document.getElementById(hostId);
const workingApt = () => targetApt || currentApt();

/** Перемикає модуль на інший екран і квартиру. Без аргументів — назад до мешканця. */
export function useOwnersTarget({ host = 'ownersContainer', apt = null } = {}) {
    hostId = host;
    targetApt = apt;
}

export const isBoardEditing = () => targetApt !== null;

// ------------------------------------------------------------
// ЗАВАНТАЖЕННЯ
// ------------------------------------------------------------
/**
 * Малює список із заявки, що на розгляді: додані й прибрані — з мітками.
 * Повертає false, якщо заявки немає (тоді показуємо звичайний список).
 */
async function renderProposed(apt) {
    try {
        const snap = await getDocs(collection(db, 'apartments', apt, 'owner_changes'));
        const req = snap.docs
            .map(d => d.data())
            .filter(c => c.status === 'pending')
            .sort((a, b) => (b.createdAt?.toMillis?.() || 0) - (a.createdAt?.toMillis?.() || 0))[0];
        if (!req) return false;

        const key = (o) => normName(o.name);
        const wasNames = new Set((req.before || []).map(key));
        const nowNames = new Set((req.after || []).map(key));

        // Для порівняння «чи змінилися дані» шукаємо ту саму людину в «було»
        const beforeBy = new Map((req.before || []).map(o => [key(o), o]));
        const same = (a, b) => a.shareFrac === b.shareFrac;
        initShared(req.after || []);
        const was = sharedFrom(req.before || []), now = sharedFrom(req.after || []);
        if (was.docInfo !== now.docInfo || was.urls.join(',') !== now.urls.join(',')) renderDocs('view', 'Змінено — чекає підтвердження правління');

        let i = 1;
        (req.after || []).forEach(o => {
            const card = renderOwnerCard(o, i++, false);
            if (!wasNames.has(key(o))) markCard(card, 'add');
            else if (!same(beforeBy.get(key(o)) || {}, o)) markCard(card, 'edit');
        });
        // Ті, кого прибирають, показуємо в кінці — з міткою
        (req.before || []).filter(o => !nowNames.has(key(o))).forEach(o => {
            const card = renderOwnerCard(o, 0, false);
            markCard(card, 'remove');
        });
        renumberOwners();
        return true;
    } catch (e) {
        console.warn('Заявка на зміну власників:', e);
        return false;
    }
}

let loadedList = '';    // чий список зараз у картках і в якому блоці

/** Є правки, яких ще немає в базі: заявку не надіслано або форма відкрита. */
function hasUnsavedWork() {
    return dirty
        || Boolean(container().querySelector('.owner-card .edit-mode:not([hidden])'))
        || Boolean(document.getElementById(`${hostId}Docs`)?.querySelector('.d-info'));
}

export async function loadOwners(apt) {
    const host = container();
    // «Потягнути, щоб оновити» перечитує весь кабінет — набране не стираємо.
    const list = `${hostId}:${apt}`;
    if (!isBoardEditing() && list === loadedList && host.querySelector('.owner-card') && hasUnsavedWork()) {
        updateOwnersCount();
        renderOwnersStatus();
        return;
    }
    loadedList = list;
    host.innerHTML = '';
    dirty = false;

    // Поки заявку розглядають, показуємо ЗАПРОПОНОВАНИЙ список, а не той,
    // що в базі. Інакше після перезавантаження мешканець не бачить ні
    // доданого співвласника, ні позначки на прибраному — і вирішує, що
    // заявка пропала.
    if (!isBoardEditing() && session.ownersStatus === 'review' && await renderProposed(apt)) {
        updateOwnersCount();
        setOwnersBaseline();
        renderOwnersStatus();
        return;
    }

    const snap = await getDocs(collection(db, 'apartments', apt, 'owners'));

    initShared(snap.docs.map(d => d.data()));
    if (snap.empty) {
        host.innerHTML = `<div class="empty-state">
            <span class="empty-icon"><svg viewBox="0 0 24 24" width="26" height="26" fill="none" stroke="currentColor" stroke-width="1.8"><path d="M20 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2"></path><circle cx="12" cy="7" r="4"></circle></svg></span>
            <p>Співвласників ще не додано</p>
            <span class="empty-hint">Натисніть «+», щоб внести дані про власність</span>
        </div>`;
    } else {
        let i = 1;
        snap.forEach(d => renderOwnerCard({ id: d.id, ...d.data() }, i++, false));
    }
    updateOwnersCount();
    setOwnersBaseline();
    renderOwnersStatus();
}

/**
 * Частки всіх співвласників однією смугою: одразу видно, хто скільки
 * має і чи складають частки цілу квартиру. Колір сегмента — колір
 * аватара того самого співвласника.
 */
function renderShareSummary() {
    const id = `${hostId}Summary`;
    let el = document.getElementById(id);
    const cards = [...container().querySelectorAll('.owner-card')]
        .filter(c => !c.dataset.removed && c.dataset.new !== '1');
    if (!cards.length) { el?.remove(); return; }
    if (!el) {
        el = document.createElement('div');
        el.id = id;
        el.className = 'owners-summary';
        container().insertAdjacentElement('beforebegin', el);
    }
    const parts = cards.map(c => ({ perc: parseFloat(c.dataset.perc) || 0, color: c.dataset.color || 'var(--ink-3)',
        name: c.querySelector('.owner-name')?.textContent || '' }));
    const total = Math.round(parts.reduce((a, p) => a + p.perc, 0) * 100) / 100;
    const whole = Math.abs(total - 100) < 0.1;
    el.innerHTML = `
        <div class="owners-summary-bar" role="img" aria-label="${parts.map(p => `${escapeHtml(p.name)} — ${p.perc}%`).join('; ')}">
            ${parts.filter(p => p.perc > 0).map(p => `<span style="flex:${p.perc} 0 0;background:${p.color}"></span>`).join('')}
            ${total < 99.9 ? `<span class="owners-summary-gap" style="flex:${Math.max(0, 100 - total)} 0 0"></span>` : ''}
        </div>
        ${whole ? '' : `<p class="owners-summary-text is-warn">Частки складають ${String(total).replace('.', ',')}% — разом має бути 100%</p>`}`;
}

export function updateOwnersCount() {
    renderShareSummary();
    const el = document.getElementById('displayOwnersCount');
    if (!el) return;
    // Рахуємо тих, хто є власником ЗАРАЗ, а не тих, хто буде після
    // заявки. Прибраний лишається власником, доки правління не
    // вирішило, а доданий ще ним не став — інакше кількість у картці
    // квартири міняється раніше за саме рішення.
    const count = container().querySelectorAll(
        '.owner-card:not([data-new="1"]):not(.owner-pending-add)').length;
    el.textContent = count > 0 ? count : '—';
}

// ------------------------------------------------------------
// ДОДАВАННЯ
// Захист від багу «кілька форм одночасно»: якщо незбережена
// картка вже відкрита — просто прокручуємо до неї.
// ------------------------------------------------------------
export function addOwner() {
    const existingNew = container().querySelector('.owner-card[data-new="1"]');
    if (existingNew) {
        existingNew.scrollIntoView({ behavior: 'smooth', block: 'center' });
        existingNew.classList.remove('shake');
        void existingNew.offsetWidth; // перезапуск анімації
        existingNew.classList.add('shake');
        existingNew.querySelector('.i-name')?.focus();
        toast('Спочатку збережіть або скасуйте поточну картку', 'info');
        return;
    }
    container().querySelector('.empty-state')?.remove();
    const card = renderOwnerCard(null, container().children.length + 1, true, true);
    card.scrollIntoView({ behavior: 'smooth', block: 'center' });
}

// ------------------------------------------------------------
// КАРТКА
// ------------------------------------------------------------
export function renderOwnerCard(ownerData, number, isEditMode, prepend = false) {
    const card = document.createElement('div');
    card.className = 'owner-card';
    const isNew = !ownerData;
    if (isNew) card.dataset.new = '1';
    if (ownerData?.id) card.dataset.id = ownerData.id;

    const name = ownerData?.name || '';
    const shareFrac = ownerData?.shareFrac || '';
    const sharePerc = ownerData?.sharePerc || '';

    // Вихідні дані — щоб потім побачити, чи щось насправді змінилося.
    // Документи тут не живуть: вони спільні для квартири (див. «Спільні документи»).
    card._original = { name, shareFrac, sharePerc };

    const percNum = parseFloat(sharePerc);
    const hasShare = sharePerc !== '' && !isNaN(percNum);
    // Точний відсоток — до сотих, але без хвоста нулів: «50%», «33,33%».
    const percLabel = hasShare ? `${String(Math.round(percNum * 100) / 100).replace('.', ',')}%` : '';
    card.dataset.perc = hasShare ? String(percNum) : '';
    card.dataset.color = avatarColors(name)[0];
    const isCustom = shareFrac && !PRESETS.includes(shareFrac);

    // Рядок списку, як у «Контактах» iOS: аватар, ПІБ, частка. Видалення
    // — у формі редагування, а не червоною кнопкою на головному екрані.
    card.innerHTML = `
        <div class="view-mode"${isEditMode ? ' hidden' : ''}>
            <div class="owner-head">
                <div class="owner-avatar" style="background: ${avatarGradient(name)};" aria-hidden="true">${escapeHtml(getInitials(name))}</div>
                <div class="owner-head-text">
                    <h3 class="owner-name">${escapeHtml(name) || 'Без імені'}</h3>
                    <span class="owner-share${shareFrac ? '' : ' owner-share-empty'}">${shareFrac
                        ? `Частка <b>${escapeHtml(shareFrac)}</b>${percLabel && shareFrac !== '1/1' ? ` · ${percLabel}` : shareFrac === '1/1' ? ' · одноосібна' : ''}`
                        : 'Частку не вказано'}</span>
                </div>
                <button type="button" class="icon-btn edit-btn" aria-label="Змінити дані: ${escapeHtml(name) || 'співвласник'}">
                    <svg viewBox="0 0 24 24" width="17" height="17" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 20h9"></path><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4z"></path></svg>
                </button>
            </div>
        </div>

        <div class="edit-mode"${isEditMode ? '' : ' hidden'}>
            <h3 class="owner-edit-title">${isNew ? 'Новий співвласник' : 'Редагування даних'}</h3>

            <div class="field">
                <label class="field-label">ПІБ співвласника</label>
                <input type="text" class="i-name field-input" value="${escapeHtml(name)}" placeholder="Іванов Іван Іванович">
            </div>

            <div class="field">
                <label class="field-label">Частка власності</label>
                <select class="i-share-preset field-input field-select">
                    <option value="">Оберіть зі списку…</option>
                    <option value="1/1|100"${shareFrac === '1/1' ? ' selected' : ''}>1/1 (100%) — одноосібна</option>
                    <option value="1/2|50"${shareFrac === '1/2' ? ' selected' : ''}>1/2 (50%)</option>
                    <option value="1/3|33.33"${shareFrac === '1/3' ? ' selected' : ''}>1/3 (33.33%)</option>
                    <option value="1/4|25"${shareFrac === '1/4' ? ' selected' : ''}>1/4 (25%)</option>
                    <option value="2/3|66.67"${shareFrac === '2/3' ? ' selected' : ''}>2/3 (66.67%)</option>
                    <option value="1/5|20"${shareFrac === '1/5' ? ' selected' : ''}>1/5 (20%)</option>
                    <option value="custom"${isCustom ? ' selected' : ''}>Інше (ввести вручну)…</option>
                </select>
                <input type="text" class="i-share-custom field-input field-input-lg"${isCustom ? '' : ' hidden'}
                       placeholder="Дріб (1/6) або відсоток (15)" value="${escapeHtml(isCustom ? shareFrac : '')}">
            </div>

            <div class="btn-row">
                <button type="button" class="btn-soft cancel-btn">Скасувати</button>
                <button type="button" class="btn-primary save-ok-btn">Зберегти</button>
            </div>
            ${isNew ? '' : '<button type="button" class="delete-btn owner-delete">Видалити співвласника</button>'}
        </div>`;

    if (prepend) container().prepend(card); else container().appendChild(card);

    wireOwnerCard(card, isNew);
    return card;
}

/**
 * Приймає правку локально й перемальовує картку з фактичних значень.
 *
 * Просто перемкнути видимість недостатньо: розмітка перегляду
 * намальована зі старих даних, і після редагування показувала б
 * «Без імені» та порожній документ. Раніше її оновлювало
 * перезавантаження з бази — тепер, коли правки йдуть заявкою,
 * перемальовуємо самі.
 */
function acceptCardEdit(card) {
    const val = (sel) => (card.querySelector(sel)?.value || '').trim();
    const preset = val('.i-share-preset');
    let shareFrac = '', sharePerc = '';
    if (preset === 'custom') {
        const calc = calculateShares(val('.i-share-custom'));
        shareFrac = calc.frac; sharePerc = calc.perc;
    } else if (preset) {
        [shareFrac, sharePerc] = preset.split('|');
    }

    const fresh = renderOwnerCard({
        id: card.dataset.id || undefined,
        name: val('.i-name'),
        shareFrac, sharePerc
    }, 1, false);

    // renderOwnerCard дописує картку в кінець — ставимо її на місце старої
    card.replaceWith(fresh);

    // Вихідні дані беремо зі СТАРОЇ картки: у нової вони вже нові.
    fresh._original = card._original;

    if (!card.dataset.id) {
        // Немає id — отже в базі такого співвласника ще немає
        markCard(fresh, 'add');
    } else {
        const o = card._original || {};
        const changed = o.name !== val('.i-name') || o.shareFrac !== shareFrac;
        if (changed) markCard(fresh, 'edit');
    }
    renumberOwners();
    return fresh;
}

/**
 * Позначає картку як запропоновану зміну.
 *
 * Доданий і прибраний співвласники лишаються на екрані, але іншим
 * накресленням і з підписом: заявку ще розглядають, і поки правління
 * не вирішило — це пропозиція, а не факт.
 */
export function markCard(card, kind) {
    card.classList.remove('owner-pending-add', 'owner-pending-remove', 'owner-pending-edit');
    card.querySelector('.owner-pending-note')?.remove();
    if (!kind) { delete card.dataset.removed; return; }

    card.classList.add(`owner-pending-${kind}`);
    if (kind === 'remove') card.dataset.removed = '1';

    const note = document.createElement('p');
    note.className = 'owner-pending-note';
    // Угорі картки вже стоїть «Прибирається», тож тут не повторюємось,
    // а кажемо головне: рішення ще не ухвалене.
    note.textContent = {
        add: 'Додається — чекає підтвердження правління',
        edit: 'Дані змінено — чекає підтвердження правління',
        remove: 'У заявці на видалення — чекає рішення правління'
    }[kind];
    card.querySelector('.view-mode')?.appendChild(note);

    // Прибраного можна повернути просто з рядка — форма редагування
    // для цього не потрібна.
    if (kind === 'remove') {
        const undo = document.createElement('button');
        undo.type = 'button';
        undo.className = 'owner-undo';
        undo.textContent = 'Повернути';
        undo.addEventListener('click', () => restoreOwner(card));
        note.appendChild(undo);
    }
}

/** Скасувати власну пропозицію прибрати співвласника. */
function restoreOwner(card) {
    markCard(card, null);
    renumberOwners();
    updateOwnersCount();
    markDirty();
}

/** Після додавання, правки чи видалення — перерахувати смугу часток. */
function renumberOwners() {
    renderShareSummary();
}

function wireOwnerCard(card, isNew) {
    const view = card.querySelector('.view-mode');
    const edit = card.querySelector('.edit-mode');

    // Редагування — олівцем або дотиком до рядка (ціль більша за 44 пт).
    const openEdit = () => {
        if (card.dataset.removed) return;
        view.hidden = true;
        edit.hidden = false;
        edit.querySelector('.i-name')?.focus({ preventScroll: true });
    };
    card.querySelector('.edit-btn').addEventListener('click', e => { e.stopPropagation(); openEdit(); });
    view.addEventListener('click', e => { if (!e.target.closest('button')) openEdit(); });

    /** Закрити форму, повернувши поля до вихідних значень. */
    const closeEdit = () => {
        const o = card._original || {};
        card.querySelector('.i-name').value = o.name || '';
        const preset = card.querySelector('.i-share-preset');
        const custom = card.querySelector('.i-share-custom');
        const isCustom = o.shareFrac && !PRESETS.includes(o.shareFrac);
        preset.value = isCustom ? 'custom' : (o.shareFrac ? `${o.shareFrac}|${o.sharePerc}` : '');
        custom.hidden = !isCustom;
        custom.value = isCustom ? o.shareFrac : '';
        card.querySelectorAll('.field-error').forEach(e => e.remove());
        card.querySelectorAll('.field-invalid').forEach(e => e.classList.remove('field-invalid'));
        edit.hidden = true;
        view.hidden = false;
    };

    card.querySelector('.cancel-btn').addEventListener('click', async () => {
        if (isNew) {
            card.remove();
            if (!container().children.length) await loadOwners(session.apt);
            updateOwnersCount();
            recomputeDirty();
        } else {
            // Повертаємо вихідні значення, а не просто ховаємо форму:
            // інакше скасована правка лишалася б у полях і рахувалася
            // як зміна.
            closeEdit();
            recomputeDirty();
        }
    });

    card.querySelector('.delete-btn')?.addEventListener('click', async () => {
        const ok = await confirmDialog('Видалити співвласника?',
            'Співвласника буде прибрано зі списку. Спільні документи квартири лишаються.');
        if (!ok) return;
        // Картку не прибираємо, а позначаємо. Інакше після надсилання
        // мешканець не бачить, що саме він запропонував прибрати, —
        // а заявку ще можуть відхилити.
        closeEdit();
        markCard(card, 'remove');
        renumberOwners();
        updateOwnersCount();
        markDirty();
    });

    const preset = card.querySelector('.i-share-preset');
    const custom = card.querySelector('.i-share-custom');
    preset.addEventListener('change', () => {
        const isCustom = preset.value === 'custom';
        custom.hidden = !isCustom;
        if (isCustom) { custom.value = ''; custom.focus(); }
    });

    card.querySelector('.save-ok-btn').addEventListener('click', async function () {
        // Перевіряємо все одразу, а не лише ПІБ. Раніше картка
        // «зберігалася» без документа, і людина дізнавалася про це аж при
        // надсиланні — курсором на імені, яке було заповнене.
        const gaps = cardGaps(card);
        if (gaps.length) {
            showCardGaps(card, gaps);
            toast(`Не заповнено: ${gaps.map(g => g.label).join(', ')}`, 'error');
            return;
        }
        card.querySelectorAll('.field-error').forEach(e => e.remove());
        // Правку приймаємо локально: у базу все піде однією заявкою.
        acceptCardEdit(card);
        markDirty();
    });
}

// ------------------------------------------------------------
// СПІЛЬНІ ДОКУМЕНТИ
// Правовстановлюючий документ один на квартиру: договір чи свідоцтво,
// що стосується одного співвласника, стосується й решти. Тому
// документи — окремим блоком під списком людей, а не в кожній картці.
// У базі вони, як і раніше, лежать у кожного співвласника (заявки,
// звірка правлінням і кворум працюють без змін) — записуємо всім однакові.
// ------------------------------------------------------------
let shared = { docInfo: '', files: [], pending: [] };

/** Документи з кількох записів: різні описи через «;», файли без повторів. */
function sharedFrom(list) {
    const infos = [...new Set(list.map(o => String(o.docInfo || '').trim()).filter(Boolean))];
    const urls = [...new Set(list.flatMap(o => String(o.fileUrls || '').split(',').map(u => u.trim()).filter(Boolean)))];
    return { docInfo: infos.join('; '), urls };
}

function initShared(list) {
    const { docInfo, urls } = sharedFrom(list);
    shared = { docInfo, files: urls.map((url, i) => ({ name: fileNameFromUrl(url, i), url, type: '', size: 0 })), pending: [] };
    renderDocs('view');
}

/** Блок документів живе одразу під списком співвласників — і в кабінеті, і в редакторі правління. */
function docsHost() {
    const id = `${hostId}Docs`;
    let el = document.getElementById(id);
    if (!el) {
        el = document.createElement('section');
        el.id = id;
        el.className = 'owners-docs';
        container().insertAdjacentElement('afterend', el);
    }
    return el;
}

const docsMissing = () => !shared.docInfo.trim();

function showDocsGap() {
    renderDocs('edit');
    const host = docsHost();
    const input = host.querySelector('.d-info');
    input.classList.add('field-invalid');
    input.insertAdjacentHTML('afterend', '<span class="field-error">Вкажіть документ про право власності</span>');
    host.scrollIntoView({ behavior: 'smooth', block: 'center' });
    setTimeout(() => input.focus(), 250);
    toast('Заповніть правовстановлюючий документ — без цього підтвердити не можна', 'error');
}

const EDIT_ICON = '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 20h9"></path><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4z"></path></svg>';

function renderDocs(mode, note = '') {
    const host = docsHost();
    const count = shared.files.length + shared.pending.length;
    if (mode === 'view') {
        host.innerHTML = `
            <div class="owner-head">
                <div class="owners-docs-icon" aria-hidden="true"><svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"></path><polyline points="14 2 14 8 20 8"></polyline><line x1="9" y1="13" x2="15" y2="13"></line><line x1="9" y1="17" x2="13" y2="17"></line></svg></div>
                <div class="owner-head-text">
                    <h3 class="owner-name">Правовстановлюючий документ</h3>
                    <span class="owner-share${shared.docInfo ? '' : ' owner-share-empty'}">${escapeHtml(shared.docInfo) || 'Не вказано — додайте договір чи свідоцтво'}</span>
                </div>
                <button type="button" class="icon-btn edit-btn" data-docs="edit" aria-label="Змінити документи">${EDIT_ICON}</button>
            </div>
            <div class="owner-attachments attach-block"></div>
            ${shared.pending.length ? `<p class="owner-pending-files">${shared.pending.length} файл(ів) буде додано після надсилання</p>` : ''}
            ${note ? `<p class="owner-pending-note">${escapeHtml(note)}</p>` : ''}`;
        renderAttachments(host.querySelector('.owner-attachments'), shared.files);
        host.querySelector('[data-docs="edit"]').addEventListener('click', () => renderDocs('edit'));
        host.querySelector('.owner-head').addEventListener('click', e => { if (!e.target.closest('button')) renderDocs('edit'); });
        return;
    }
    const before = { docInfo: shared.docInfo, files: [...shared.files], pending: [...shared.pending] };
    host.innerHTML = `
        <h3 class="owner-edit-title">Правовстановлюючі документи</h3>
        <p class="owners-docs-hint">Один комплект на квартиру — стосується всіх співвласників.</p>
        <div class="field">
            <label class="field-label">Дані документа</label>
            <input type="text" class="d-info field-input" value="${escapeHtml(shared.docInfo)}" placeholder="Договір купівлі-продажу №123 від 01.02.2010">
        </div>
        <div class="field">
            <span class="field-label">Скани та фото документів${count ? ` · ${count}` : ''}</span>
            <label class="dropzone">
                <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"></path><polyline points="17 8 12 3 7 8"></polyline><line x1="12" y1="3" x2="12" y2="15"></line></svg>
                <span class="dropzone-text">Додати файли</span>
                <span class="dropzone-hint">Фото або PDF</span>
                <input type="file" class="d-files hidden-file-input" multiple accept="image/*,application/pdf">
            </label>
            <div class="file-chips owner-file-chips"></div>
        </div>
        <div class="btn-row">
            <button type="button" class="btn-soft" data-docs="cancel">Скасувати</button>
            <button type="button" class="btn-primary" data-docs="save">Зберегти</button>
        </div>`;
    const chips = () => renderFileManager(host.querySelector('.owner-file-chips'), shared.files, shared.pending,
        (idx) => { shared.files.splice(idx, 1); chips(); },
        (idx) => { shared.pending.splice(idx, 1); chips(); });
    chips();
    const files = host.querySelector('.d-files');
    files.addEventListener('change', () => { shared.pending.push(...fitUploadLimit(files.files)); files.value = ''; chips(); });
    host.querySelector('[data-docs="cancel"]').addEventListener('click', () => {
        Object.assign(shared, before);
        renderDocs('view');
        recomputeDirty();
    });
    host.querySelector('[data-docs="save"]').addEventListener('click', () => {
        const info = host.querySelector('.d-info').value.trim();
        if (!info) {
            host.querySelectorAll('.field-error').forEach(e => e.remove());
            const input = host.querySelector('.d-info');
            input.classList.add('field-invalid');
            input.insertAdjacentHTML('afterend', '<span class="field-error">Вкажіть документ про право власності</span>');
            input.focus();
            return;
        }
        shared.docInfo = info;
        const changed = info !== before.docInfo || shared.pending.length !== before.pending.length
            || shared.files.map(f => f.url).join(',') !== before.files.map(f => f.url).join(',');
        renderDocs('view', changed ? (isBoardEditing() ? 'Змінено — збережіть список' : 'Змінено — надішліть зміни правлінню') : '');
        markDirty();
    });
}

// ------------------------------------------------------------
// ЗБЕРЕЖЕННЯ
// Раніше тут спершу видалялися ВСІ співвласники, і лише потім
// записувалися нові — обрив мережі між цими кроками знищував
// дані назавжди. Тепер це один атомарний batch: або все, або нічого.
// ------------------------------------------------------------
/** Збирає те, що зараз у картках. Нічого не пише. */
async function collectOwners() {
    const apt = workingApt();
    if (!apt) throw new Error('Користувач не автентифікований');

    const cards = Array.from(container().querySelectorAll('.owner-card'));

    // 1. Спершу вивантажуємо файли (найдовша операція) — до будь-яких змін у базі.
    // Документи спільні: вивантажуємо один раз і записуємо кожному співвласнику.
    const uploaded = await Promise.all(shared.pending.map(async (file) => {
        const fileRef = sRef(storage, `apartments/${apt}/${Date.now()}_${file.name}`);
        await uploadBytes(fileRef, file);
        return getDownloadURL(fileRef);
    }));
    if (uploaded.length) {
        shared.files.push(...uploaded.map((url, i) => ({ name: fileNameFromUrl(url, i), url, type: '', size: 0 })));
        shared.pending = [];
        renderDocs('view');
    }
    const docInfo = shared.docInfo.trim();
    const fileUrls = shared.files.map(f => f.url).join(',');

    const payloads = [];
    for (const card of cards) {
        if (card.dataset.removed) continue;         // запропоновано прибрати
        const name = card.querySelector('.i-name').value.trim();
        if (!name) continue;

        const presetValue = card.querySelector('.i-share-preset').value;
        const customValue = card.querySelector('.i-share-custom').value;
        let shareFrac = '', sharePerc = '';
        if (presetValue === 'custom') {
            const calc = calculateShares(customValue);
            shareFrac = calc.frac; sharePerc = calc.perc;
        } else if (presetValue) {
            [shareFrac, sharePerc] = presetValue.split('|');
        }

        payloads.push({
            id: card.dataset.id || null,
            data: { name, docInfo, shareFrac, sharePerc, fileUrls }
        });
    }

    return payloads;
}

/**
 * Запис напряму — тільки для правління.
 *
 * Мешканець пропонує, правління вирішує; коли правління саме вносить
 * дані за літню людину, погоджувати нема з ким — воно і є тим, хто
 * погоджує.
 */
export async function saveOwnersDirect() {
    const apt = workingApt();
    const payloads = await collectOwners();
    const ownersRef = collection(db, 'apartments', apt, 'owners');
    const existing = await getDocs(ownersRef);

    const batch = writeBatch(db);
    const keep = new Set(payloads.map(p => p.id).filter(Boolean));
    existing.forEach(d => { if (!keep.has(d.id)) batch.delete(d.ref); });
    payloads.forEach(p => batch.set(p.id ? doc(ownersRef, p.id) : doc(ownersRef), p.data));
    batch.set(doc(db, 'apartments', apt), {
        ownersStatus: 'confirmed',
        ownersConfirmedAt: serverTimestamp(),
        ownersConfirmedBy: 'board'
    }, { merge: true });
    await batch.commit();
    return apt;
}

/**
 * Надсилає правки як ЗАЯВКУ, а не запис.
 *
 * Кворум рахує унікальних власників, тож дописаний співвласник — це
 * дописаний голос. Досі мешканець міг зробити це сам: правила
 * дозволяли йому писати у власний список. Тепер він пропонує, а
 * рішення ухвалює правління.
 */
export async function submitOwnerChanges(reason) {
    const apt = workingApt();
    if (!apt) throw new Error('Користувач не автентифікований');

    const after = await collectOwners();
    const snap = await getDocs(collection(db, 'apartments', apt, 'owners'));
    const before = snap.docs.map(d => {
        const o = d.data();
        return { name: o.name || '', shareFrac: o.shareFrac || '', sharePerc: o.sharePerc || '',
                 docInfo: o.docInfo || '', fileUrls: o.fileUrls || '' };
    });

    // Разом або ніяк: заявка без статусу «на розгляді» виглядала б як
    // ненадіслана, і мешканець відправив би її вдруге.
    const batch = writeBatch(db);
    batch.set(doc(collection(db, 'apartments', apt, 'owner_changes')), {
        before,
        after: after.map(p => p.data),
        reason,
        status: 'pending',
        createdAt: serverTimestamp()
    });
    batch.update(doc(db, 'apartments', apt), {
        ownersStatus: 'review',
        ownersConfirmedBy: 'apt'
    });
    await batch.commit();
}

// ------------------------------------------------------------
// ПІДТВЕРДЖЕННЯ СПИСКУ
//
// Головна дія мешканця — не «заповнити», а «підтвердити»: для
// більшості квартир дані вже правильні. Тому підтвердження коштує
// один дотик, а редагування — це виняток, у який заходить меншість.
// ------------------------------------------------------------
let dirty = false;
let baseline = null;    // стан списку, з яким порівнюємо

/**
 * Знімок того, що зараз у картках.
 *
 * Сортуємо за іменем: власники не мають порядку, тож переставлення
 * карток не є зміною даних. Картки, ще не прийняті («нові» в режимі
 * редагування), у знімок не входять — вони ще не частина пропозиції.
 */
function snapshotOwners() {
    const owners = [...container().querySelectorAll('.owner-card')]
        .filter(c => !c.dataset.removed && c.dataset.new !== '1')
        .map(c => {
            const val = (sel) => (c.querySelector(sel)?.value || '').trim();
            const preset = val('.i-share-preset');
            let shareFrac = '';
            if (preset === 'custom') shareFrac = calculateShares(val('.i-share-custom')).frac;
            else if (preset) shareFrac = preset.split('|')[0];
            return { name: val('.i-name'), shareFrac };
        })
        .sort((a, b) => normName(a.name).localeCompare(normName(b.name), 'uk'));
    return { owners, docs: { docInfo: shared.docInfo.trim(), files: shared.files.map(f => f.url).join(',') } };
}

/** Запамʼятати поточний стан як «незмінений». */
export function setOwnersBaseline() {
    baseline = snapshotOwners();
    dirty = false;
}

/**
 * Чи справді щось змінилося.
 *
 * Раніше тут стояв прапорець «щось чіпали», і кнопка «Надіслати»
 * зʼявлялася навіть після скасування власної ж дії — прибрав
 * співвласника й повернув назад. Тепер порівнюємо з початковим станом.
 */
function recomputeDirty() {
    dirty = shared.pending.length > 0 || JSON.stringify(snapshotOwners()) !== JSON.stringify(baseline);
    renderOwnersStatus();
}

// Поля, без яких картку не можна вважати заповненою, і те, як про це
// сказати. Підпис стоїть біля самого поля: «заповніть документ» під
// іменем нічого не пояснює.
const REQUIRED = [
    { sel: '.i-name', label: 'ПІБ', msg: 'Вкажіть прізвище, імʼя та по батькові' },
    { sel: '.i-share-preset', label: 'частку', msg: 'Оберіть частку власності' }
];

/** Чого бракує саме в цій картці. */
function cardGaps(card) {
    const val = (sel) => (card.querySelector(sel)?.value || '').trim();
    return REQUIRED.filter(f => {
        if (f.sel !== '.i-share-preset') return !val(f.sel);
        const preset = val('.i-share-preset');
        return preset === 'custom' ? !val('.i-share-custom') : !preset;
    });
}

/** Малює підписи біля незаповнених полів і веде до першого з них. */
function showCardGaps(card, gaps) {
    card.querySelectorAll('.field-error').forEach(e => e.remove());
    card.querySelectorAll('.field-invalid').forEach(e => e.classList.remove('field-invalid'));

    gaps.forEach(f => {
        const input = card.querySelector(f.sel === '.i-share-preset' && card.querySelector('.i-share-preset')?.value === 'custom'
            ? '.i-share-custom' : f.sel);
        if (!input) return;
        input.classList.add('field-invalid');
        const msg = document.createElement('span');
        msg.className = 'field-error';
        msg.textContent = f.msg;
        input.insertAdjacentElement('afterend', msg);
    });

    const first = card.querySelector('.field-invalid');
    first?.scrollIntoView({ behavior: 'smooth', block: 'center' });
    setTimeout(() => first?.focus(), 250);
}

/**
 * Чого бракує в картках.
 *
 * Підтвердити неповний список не можна: саме за цими даними рахується
 * кворум, а частка й документ — підстава права власності. Порожнє поле
 * означає, що дані просто перенесли з паперу й ніхто їх не звіряв.
 */
function ownerProblems() {
    const out = [];
    container().querySelectorAll('.owner-card').forEach(card => {
        if (card.dataset.removed) return;           // його все одно прибирають
        const gaps = cardGaps(card);
        if (gaps.length) out.push({ card, missing: gaps.map(g => g.label) });
    });
    return out;
}

/** Чого бракує загалом: поля карток і спільний документ квартири. */
function missingLabels() {
    const labels = new Set(ownerProblems().flatMap(p => p.missing));
    if (docsMissing() && container().querySelector('.owner-card')) labels.add('документ');
    return [...labels];
}

/** Показує, де саме бракує даних, і веде до першої такої картки. */
function showProblems(problems) {
    container().querySelectorAll('.owner-card').forEach(c => c.classList.remove('owner-incomplete'));
    problems.forEach(p => p.card.classList.add('owner-incomplete'));

    const first = problems[0];
    // Розгортаємо картку й ведемо до конкретного порожнього поля,
    // а не просто до імені.
    first.card.querySelector('.view-mode').hidden = true;
    first.card.querySelector('.edit-mode').hidden = false;
    showCardGaps(first.card, cardGaps(first.card));

    const what = [...new Set(problems.flatMap(p => p.missing))].join(', ');
    toast(`Заповніть ${what} — без цього підтвердити не можна`, 'error');
}


function markDirty() {
    recomputeDirty();
}

async function confirmOwners(btn) {
    if (!container().querySelectorAll('.owner-card:not([data-removed])').length) {
        return toast('Спочатку додайте хоча б одного співвласника', 'error');
    }
    if (docsMissing()) return showDocsGap();
    const problems = ownerProblems();
    if (problems.length) return showProblems(problems);

    setBusy(btn, true, 'Зберігаємо…');
    try {
        await updateDoc(doc(db, 'apartments', workingApt()), {
            ownersStatus: 'confirmed',
            ownersConfirmedAt: serverTimestamp(),
            ownersConfirmedBy: 'apt'
        });
        session.ownersStatus = 'confirmed';
        dirty = false;
        toast('Дякуємо! Список підтверджено', 'success');
        renderOwnersStatus();
    } catch (e) {
        console.error('Підтвердження списку:', e);
        toast('Не вдалося зберегти. Перевірте інтернет.', 'error');
        setBusy(btn, false);
    }
}

async function sendChanges(btn) {
    // Рахуємо тих, хто лишається: прибрані картки нікуди не зникають з
    // екрана, тож звичайна перевірка на порожній список їх не бачила —
    // і можна було надіслати квартиру взагалі без власників.
    const remaining = container().querySelectorAll('.owner-card:not([data-removed])').length;
    if (!remaining) {
        return toast('У квартири має лишитися хоча б один власник', 'error');
    }
    if (docsMissing()) return showDocsGap();
    const problems = ownerProblems();
    if (problems.length) return showProblems(problems);

    const reason = await promptDialog(
        'Що змінилося?',
        'Правління звірить зміни з документами. Напишіть коротко підставу — так перевірка пройде швидше.',
        { placeholder: 'Напр.: успадкував частку у 2024 році', confirmLabel: 'Надіслати' });
    if (!reason) return;

    setBusy(btn, true, 'Надсилаємо…');
    try {
        await submitOwnerChanges(reason);
        session.ownersStatus = 'review';
        dirty = false;
        toast('Заявку надіслано правлінню', 'success');
        renderOwnersStatus();
    } catch (e) {
        // Помилку показуємо як є: «не вдалося» без причини змушує
        // тицяти кнопку наосліп. Стан повертаємо, щоб можна було
        // спробувати ще раз.
        console.error('Заявка на зміну власників:', e);
        toast(e?.code === 'permission-denied'
            ? 'Немає доступу. Скажіть правлінню — потрібно оновити правила бази.'
            : 'Не вдалося надіслати. Перевірте інтернет і спробуйте ще раз.', 'error');
        setBusy(btn, false);
        renderOwnersStatus();
    }
}

/** Стан звірки — коротко, біля заголовка розділу. */
function renderStatusChip(st) {
    const chip = document.getElementById('ownersStatusChip');
    if (!chip) return;
    const map = {
        confirmed: { text: 'звірено', cls: 'own-chip-ok', icon: '<polyline points="20 6 9 17 4 12"></polyline>' },
        review: { text: 'на розгляді', cls: 'own-chip-wait', icon: '<circle cx="12" cy="12" r="9"></circle><polyline points="12 7 12 12 15 14"></polyline>' }
    };
    const m = map[st];
    chip.hidden = !m;
    if (!m) return;
    chip.className = `own-chip ${m.cls}`;
    chip.innerHTML = `<svg viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round">${m.icon}</svg>${m.text}`;
}

export function renderOwnersStatus() {
    // Правління редагує напряму — прохання підтвердити тут ні до чого.
    if (isBoardEditing()) return;
    const host = document.getElementById('ownersStatusHost');
    if (!host) return;

    // Смужка вгорі: секція співвласників — унизу довгого екрана, і без
    // неї прохання побачили б лише ті, хто гортає до кінця.
    const banner = document.getElementById('ownersBanner');
    if (banner) banner.hidden = dirty || session.ownersStatus !== 'pending';
    renderStatusChip(dirty ? '' : session.ownersStatus);

    if (dirty) {
        const gaps = missingLabels();
        host.innerHTML = `<div class="own-status own-status-edit">
            <p class="own-status-text">Зміни ще не надіслано. Правління звірить їх із документами.</p>
            ${gaps.length ? `<p class="own-status-text own-status-gap">Бракує: ${escapeHtml(gaps.join(', '))}. Без цього надіслати не можна.</p>` : ''}
            <button type="button" class="btn-primary" id="sendOwnerChangesBtn">Надіслати на перевірку</button>
        </div>`;
        document.getElementById('sendOwnerChangesBtn')
            .addEventListener('click', function () { sendChanges(this); });
        return;
    }

    const st = session.ownersStatus;
    const d = session.ownersDecision;

    // Відмова лишається блоком і стоїть першою: вона вимагає дії, і
    // згорнути її в значок означало б лишити людину без пояснення,
    // що саме не так і що робити далі.
    const decision = (st === 'pending' && d?.status === 'rejected')
        ? `<div class="own-status own-status-reject">
               <p class="own-status-title">Правління не прийняло зміни</p>
               <p class="own-status-text">${escapeHtml(d.note || 'Причину не вказано')}</p>
               <p class="own-status-text own-status-next">Виправте дані й надішліть ще раз —
                   або підтвердіть список, якщо він усе-таки вірний.</p>
           </div>`
        : '';

    // Тут нічого не потрібно від мешканця: стан несе значок у заголовку,
    // а про саме рішення правління приходить сповіщення в дзвіночок.
    if (st === 'review' || st === 'confirmed') { host.innerHTML = ''; return; }

    // Одразу кажемо, чого бракує, — щоб людина не тицяла кнопку
    // й не отримувала відмову.
    const gaps = missingLabels();
    const gapNote = gaps.length
        ? `<p class="own-status-text own-status-gap">Бракує: ${escapeHtml(gaps.join(', '))}.
           Заповніть, і кнопка спрацює.</p>`
        : '';

    host.innerHTML = decision + `<div class="own-status own-status-ask">
        <p class="own-status-title">Перевірте, будь ласка, список</p>
        <p class="own-status-text">Голосування ОСББ рахується за співвласниками. Щоб ваш голос
            рахувався правильно, підтвердіть, що дані вірні — або виправте їх.</p>
        ${gapNote}
        <button type="button" class="btn-primary" id="confirmOwnersBtn">Так, усе правильно</button>
    </div>`;
    document.getElementById('confirmOwnersBtn')
        .addEventListener('click', function () { confirmOwners(this); });
}

export function initOwners() {
    document.getElementById('addOwnerBtn')?.addEventListener('click', addOwner);
    document.getElementById('ownersBanner')?.addEventListener('click', () => {
        document.getElementById('ownersStatusHost')
            ?.scrollIntoView({ behavior: 'smooth', block: 'center' });
    });
}
