// Публічна сторінка: лише локальні дрібниці, без сесії й без звернень до бекенду.
// Без JavaScript сторінка читається повністю: усі три кабінети видно один під одним,
// можливості розгорнуті, фасад показує оплати, а заявка відкриває лист напряму.
document.documentElement.classList.add('js');

const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
const phoneLayout = window.matchMedia('(max-width: 680px)');

// ---------- Меню на вузькому екрані ----------
const menuBtn = document.querySelector('.menu-btn');
const nav = document.getElementById('siteNav');
const setMenu = open => {
    nav?.classList.toggle('is-open', open);
    menuBtn?.setAttribute('aria-expanded', String(open));
    if (menuBtn) menuBtn.textContent = open ? 'Закрити' : 'Меню';
};
menuBtn?.addEventListener('click', () => setMenu(!nav.classList.contains('is-open')));
nav?.addEventListener('click', e => { if (e.target.closest('a')) setMenu(false); });
document.addEventListener('keydown', e => {
    if (e.key !== 'Escape' || !nav?.classList.contains('is-open')) return;
    setMenu(false);
    menuBtn.focus();
});
document.addEventListener('click', e => { if (!e.target.closest('.site-header')) setMenu(false); });

// ---------- Фасад: три погляди на ті самі квартири ----------
const house = document.querySelector('.house');
if (house) {
    const windows = [...house.querySelectorAll('.win')];
    const lenses = [...house.querySelectorAll('[data-lens]')];
    const sum = house.querySelector('.house-sum');
    const picked = document.getElementById('picked');
    const textKey = { pay: 'payText', req: 'reqText', vote: 'voteText' };
    let current = house.querySelector('.win.is-picked') || windows[0];

    const describe = () => {
        const view = house.dataset.view;
        picked.querySelector('b').textContent = `Квартира ${current.dataset.n}, ${current.dataset.floor}-й поверх`;
        picked.querySelector('span').textContent = current.dataset[textKey[view]];
        windows.forEach(w => w.setAttribute('aria-label', `Квартира ${w.dataset.n}. ${w.dataset[textKey[view]]}`));
    };
    const pick = (win, focus = false) => {
        current.classList.remove('is-picked');
        current.tabIndex = -1;
        current = win;
        current.classList.add('is-picked');
        current.tabIndex = 0;
        if (focus) current.focus();
        describe();
    };
    // Один зупинник табуляції на весь фасад; між вікнами — стрілками.
    windows.forEach(w => { w.tabIndex = w === current ? 0 : -1; w.addEventListener('click', () => pick(w)); });
    house.querySelector('.windows').addEventListener('keydown', e => {
        const step = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -4, ArrowDown: 4 }[e.key];
        const next = step && windows[windows.indexOf(current) + step];
        if (!next) return;
        e.preventDefault();
        pick(next, true);
    });
    lenses.forEach(button => button.addEventListener('click', () => {
        const view = button.dataset.lens;
        house.classList.remove('is-intro');
        house.dataset.view = view;
        lenses.forEach(b => b.setAttribute('aria-pressed', String(b === button)));
        sum.textContent = sum.dataset[view];
        describe();
    }));
    if (!reduced) house.classList.add('is-intro');
}

// ---------- Вкладки кабінетів ----------
const tabs = [...document.querySelectorAll('.role-tab')];
function selectRole(tab, focus = false) {
    tabs.forEach(t => {
        const on = t === tab;
        t.setAttribute('aria-selected', String(on));
        t.tabIndex = on ? 0 : -1;
        document.getElementById(t.getAttribute('aria-controls')).hidden = !on;
    });
    if (focus) tab.focus();
}
tabs.forEach((tab, i) => {
    tab.addEventListener('click', () => selectRole(tab));
    tab.addEventListener('keydown', e => {
        const next = { ArrowRight: tabs[(i + 1) % tabs.length], ArrowLeft: tabs[(i - 1 + tabs.length) % tabs.length], Home: tabs[0], End: tabs.at(-1) }[e.key];
        if (!next) return;
        e.preventDefault();
        selectRole(next, true);
    });
});
// Посилання виду landing.html#roles-acc відкриває потрібний кабінет одразу.
const roleFromHash = () => {
    const match = location.hash.match(/^#roles-(board|acc|res)$/);
    const tab = match && tabs.find(t => t.dataset.role === match[1]);
    if (!tab) return;
    selectRole(tab);
    document.getElementById('roles')?.scrollIntoView();
};
window.addEventListener('hashchange', roleFromHash);
roleFromHash();

// ---------- Можливості: на телефоні — згорнутий список, на компʼютері — усе відкрито ----------
const groups = [...document.querySelectorAll('.index details')];
const fitGroups = () => groups.forEach(group => {
    group.open = !phoneLayout.matches;
    group.querySelector('summary').tabIndex = phoneLayout.matches ? 0 : -1;
});
fitGroups();
phoneLayout.addEventListener('change', fitGroups);
document.querySelector('.index')?.addEventListener('click', e => { if (!phoneLayout.matches && e.target.closest('summary')) e.preventDefault(); });

// ---------- Заявка: сервера немає, тож готуємо лист і даємо його відкрити або скопіювати ----------
const form = document.getElementById('leadForm');
form?.addEventListener('submit', e => {
    e.preventDefault();
    const data = new FormData(form);
    const value = name => String(data.get(name) || '').trim();
    const text = [
        'Добрий день! Хочу підключити будинок до «Кабінету ОСББ».',
        '',
        `Імʼя: ${value('name')}`,
        `Телефон: ${value('phone')}`,
        `Будинок: ${value('house')}`,
        ...(value('flats') ? [`Квартир: ${value('flats')}`] : []),
        `Роль: ${value('role')}`
    ].join('\n');
    const to = form.getAttribute('action').replace(/^mailto:/, '');
    const subject = `Підключення ОСББ — ${value('house')}`;
    document.getElementById('leadText').textContent = text;
    document.getElementById('leadMail').href = `mailto:${to}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(text)}`;
    const ready = document.getElementById('leadReady');
    ready.hidden = false;
    ready.scrollIntoView({ block: 'nearest', behavior: reduced ? 'auto' : 'smooth' });
    document.getElementById('leadMail').focus({ preventScroll: true });
});
const copyBtn = document.getElementById('leadCopy');
copyBtn?.addEventListener('click', async () => {
    const source = document.getElementById('leadText');
    try {
        await navigator.clipboard.writeText(source.textContent);
        copyBtn.textContent = 'Текст скопійовано';
    } catch {
        // Буфер недоступний: виділяємо текст, щоб скопіювати вручну.
        getSelection().selectAllChildren(source);
        copyBtn.textContent = 'Текст виділено';
    }
});
form?.addEventListener('input', () => {
    document.getElementById('leadReady').hidden = true;
    if (copyBtn) copyBtn.textContent = 'Скопіювати текст';
});

// ---------- Телефон: панель дій зʼявляється після кнопок першого екрана й ховається біля форми ----------
const mCta = document.getElementById('mCta');
if (mCta && 'IntersectionObserver' in window) {
    const state = { actions: true, contact: false };
    const sync = () => mCta.classList.toggle('is-on', !state.actions && !state.contact);
    const watch = (el, key) => el && new IntersectionObserver(([entry]) => { state[key] = entry.isIntersecting; sync(); }).observe(el);
    watch(document.querySelector('.hero-actions'), 'actions');
    watch(document.getElementById('contact'), 'contact');
}
