// Пряме посилання на екран мешканця: demo.html?role=resident&open=power.
// Кабінети правління й бухгалтера відкривають розділ за адресою (#meetings),
// а в мешканця розділів в адресі немає — натискаємо ту саму кнопку, що й людина.
// Спрацьовує один раз: після оновлення сторінки демо починається з головної.
const KEY = 'uspih_demo_open';
const BUTTONS = { power: '#openScheduleBtn', vote: '#menuPollsBtn', pay: '#payBtn', requests: '#menuRequestsBtn', chat: '#menuChatBtn' };

let wanted = null;
try { wanted = sessionStorage.getItem(KEY); sessionStorage.removeItem(KEY); } catch { /* приватний режим */ }
const selector = Object.hasOwn(BUTTONS, wanted || '') ? BUTTONS[wanted] : null;
if (selector) {
    const until = performance.now() + 15000;
    const timer = setInterval(() => {
        const button = document.querySelector(selector);
        if (button?.offsetParent) { clearInterval(timer); button.click(); }
        else if (performance.now() > until) clearInterval(timer);
    }, 120);
}
