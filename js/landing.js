// Публічна сторінка: лише локальні дрібниці, без сесії й без звернень до бекенду.
// Без JavaScript сторінка читається повністю: завдання зі знімками й можливості
// видно одразу, а заявка відкриває лист напряму.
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

// ---------- Телефон: панель дій зʼявляється після панелі ролей й ховається біля форми ----------
const mCta = document.getElementById('mCta');
if (mCta && 'IntersectionObserver' in window) {
    const state = { actions: true, contact: false };
    const sync = () => mCta.classList.toggle('is-on', !state.actions && !state.contact);
    const watch = (el, key) => el && new IntersectionObserver(([entry]) => { state[key] = entry.isIntersecting; sync(); }).observe(el);
    watch(document.getElementById('bells'), 'actions');
    watch(document.getElementById('contact'), 'contact');
}
