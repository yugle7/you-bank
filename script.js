// 1. Константы и состояние

const $ = id => document.getElementById(id);

const language = navigator.language.startsWith('ru') ? 'ru' : 'en';
const S = translations[language];

const DAY = 24 * 60 * 60 * 1000;

const APP_URL = new URL('.', location).href;
const API_URL = 'https://functions.yandexcloud.net/d4esid3j94ocemgebd5b';

// Приложения для входа, эти номера не секретные
const YANDEX_ID = 'aaf3f75ab5304606a4487bc83812233e';
const GOOGLE_ID = '912721990024-tl9eak415l5vqfaorrum0cmt4voog5lc.apps.googleusercontent.com';

// Все данные под одним ключом: на github.io localStorage общий с другими приложениями
const STORAGE_KEY = 'you-bank';
const INVITE_KEY = 'you-bank-invite'; // приглашение лежит в sessionStorage, пока должник не войдет
const NO_STATE = {token: null, me: null, debts: []};

let state = JSON.parse(localStorage.getItem(STORAGE_KEY)) ?? NO_STATE;
let changes = 0; // сколько раз долги меняли на сервере

let debt; // открытый долг
let sums; // его суммы по дням

// 2. Утилиты

// Даты хранятся строками ГГГГ-ММ-ДД, а считаются номерами дней
const getToday = () => new Date().toLocaleDateString('sv');
const toDay = date => Date.parse(date) / DAY;
const toDate = day => new Date(day * DAY).toISOString().slice(0, 10);

// Название месяца или дня недели, без «г.» в конце
const formatDay = (day, options) => new Date(day * DAY)
    .toLocaleDateString(language, {...options, timeZone: 'UTC'}).replace(/\sг\.$/, '');
const getDateText = date => date.split('-').reverse().join('.'); // 25.12.2026

const getSumText = (sum, currency) => new Intl.NumberFormat(language, {
    style: 'currency', currency, currencyDisplay: 'narrowSymbol', maximumFractionDigits: 0
}).format(sum);

const getRateText = rate => `${rate.toLocaleString(language)}\u00a0%`; // неразрывный пробел

const show = (id, visible) => $(id).classList.toggle('hidden', !visible);

const getIcon = name => `<svg><use href="sprite.svg#${name}"></use></svg>`;

// Текст добавляется через append, поэтому имена пользователей не могут стать разметкой
const create = (tag, className, ...children) => {
    const element = document.createElement(tag);
    element.className = className;
    element.append(...children);
    return element;
};

// 3. Сервер

const setState = newState => {
    state = newState;
    localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
    renderPage();
};

const logout = () => {
    changes++; // ответ, который придет после выхода, не нужен
    setState(NO_STATE);
};

// Любое действие возвращает свежий список долгов
const request = async (action, params) => {
    const res = await fetch(API_URL, {method: 'POST', body: JSON.stringify({token: state.token, action, ...params})});
    if (res.status === 401) logout();
    if (!res.ok) throw new Error(res.status);
    return res.json();
};

// После входа через Google сервер присылает новый токен
const update = ({me, debts, token = state.token}) => {
    debts.sort((a, b) => b.events[0].date.localeCompare(a.events[0].date));
    setState({token, me, debts});
};

// Без сети остаются сохраненные долги. Ответ, который устарел из-за изменения, не нужен
const sync = async () => {
    if (!state.token && !debt || document.body.inert) return;
    const before = changes;
    try {
        const data = await (state.token ? request('list') : request('view', getInvite()));
        if (before === changes) update(data);
    } catch {
        if (state.token && !state.me) alert(S.failed);
    }
};

const change = async (action, params) => {
    changes++;
    document.body.inert = true;
    try {
        const data = await request(action, params);
        update(data);
        return data;
    } catch (error) {
        if (error.message !== '401') alert(S.failed);
    } finally {
        document.body.inert = false;
    }
};

// 4. Долг

// Событие: {date, sum, rate}. Выдача — sum и rate, увеличение и списание — sum с плюсом или минусом, смена процента — rate.
// Возвращает суммы по дням, от выдачи до сегодня
const getHistory = events => {
    const last = Math.max(toDay(getToday()), ...events.map(e => toDay(e.date)));
    const sums = [];
    let sum = 0;
    let growth = 1; // во сколько раз сумма вырастает за день: за 365 дней выходит ровно годовая ставка

    for (let day = toDay(events[0].date); day <= last; day++) {
        sum *= growth;
        for (const event of events.filter(e => toDay(e.date) === day)) {
            sum += event.sum ?? 0;
            if (event.rate !== undefined) growth = (1 + event.rate / 100) ** (1 / 365);
            if (Math.round(sum) <= 0) sum = 0;
        }
        sums.push(sum);
    }
    return sums;
};

// События хранятся в порядке ввода, а дату можно выбрать прошлую
const sortEvents = events => events.toSorted((a, b) => a.date.localeCompare(b.date));
const getRate = debt => sortEvents(debt.events).findLast(e => e.rate !== undefined).rate;

const isMine = debt => !!state.me && debt.lender.id === state.me.id; // без входа видны только чужие долги
const getName = debt => isMine(debt) ? debt.name : debt.lender.name;

// 5. Список долгов

const createRow = ({debt, sum}) => {
    const row = create('a', sum ? 'line' : 'line closed',
        create('span', 'name', getName(debt)), create('span', 'mono', getSumText(sum, debt.currency)));
    row.href = `#${debt.id}`;
    return row;
};

// Погашенные долги идут в конце списка и не входят в итог
const renderSection = (element, items) => {
    const open = items.filter(item => item.sum);
    const closed = items.filter(item => !item.sum);
    const totals = Object.entries(Object.groupBy(open, item => item.debt.currency))
        .map(([currency, group]) => getSumText(group.reduce((total, item) => total + item.sum, 0), currency));

    element.replaceChildren(...[...open, ...closed].map(createRow));
    if (!items.length) element.append(create('p', 'help', S.empty));
    if (open.length) element.append(create('p', 'total help mono', totals.join(' + ')));
};

const renderList = () => {
    const items = state.debts.map(debt => ({debt, sum: getHistory(debt.events).at(-1)}));
    const borrowed = items.filter(item => !isMine(item.debt));

    renderSection($('lent'), items.filter(item => isMine(item.debt)));
    renderSection($('borrowed'), borrowed);
    show('borrowed-section', borrowed.length);
};

// 6. Календарь: общий для нового долга и шторки

const getMonth = (day, add = 0) => {
    const date = new Date(day * DAY);
    return Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + add, 1) / DAY;
};

// Дополняет дату по мере ввода: 5 → 05., 25.3 → 25.03., 25.12.26 → 25.12.2026
const maskDate = text => text
    .replace(/\b(\d)\D/g, '0$1') // точка после одной цифры
    .replace(/\D/g, '')
    .replace(/^([4-9]|3[2-9])/, '0$1') // такого дня нет, значит, это уже месяц
    .replace(/(?<=^\d\d)([2-9]|1[3-9])/, '0$1') // такого месяца нет, значит, это уже год
    .replace(/^00|(?<=^\d\d)00/g, '01')
    .replace(/(?<=^\d{4})(?!19|20)\d\d/, '20$&')
    .slice(0, 8)
    .replace(/^\d\d|(?<=^\d\d)\d\d/g, '$&.');

// Возвращает функцию, которая показывает в форме дату и дни от min до max, а при выборе даты вызывает onSelect
const createCalendar = form => {
    const find = name => form.querySelector(`.${name}`);
    const input = find('date-text');
    let options; // {min, max, onSelect}
    let month; // первый день показанного месяца

    const setDate = date => {
        form.date.value = date;
        input.value = getDateText(date);
        input.setCustomValidity('');
        showMonth(getMonth(toDay(date)));
        options.onSelect?.(date);
    };

    // Несуществующая дата (30.02) после преобразования изменится
    const isAvailable = date =>
        new Date(date).toJSON()?.slice(0, 10) === date && date >= options.min && date <= options.max;

    const showMonth = newMonth => {
        month = newMonth;
        find('month').textContent = formatDay(month, {month: 'long', year: 'numeric'});

        const buttons = [];
        for (let day = month; day < getMonth(month, 1); day++) buttons.push(createDay(toDate(day), day - month + 1));
        buttons[0].style.gridColumnStart = (new Date(month * DAY).getUTCDay() + 6) % 7 + 1;
        find('dates').replaceChildren(...buttons);
    };

    const createDay = (date, number) => {
        const button = create('button', date === form.date.value ? 'selected' : date === getToday() ? 'today' : '', number);
        button.type = 'button';
        button.disabled = !isAvailable(date);
        button.onclick = () => setDate(date);
        return button;
    };

    // Дату можно вписать. Новая цифра стирает все, что правее нее. Пока дата не подходит, форма не отправится
    input.oninput = e => {
        let text = input.value.slice(0, input.selectionStart);
        if (e.inputType === 'deleteContentBackward') text = text.replace(/^(\d|\d\d\.\d)\d$/, '$1'); // точка стирается с цифрой
        text = maskDate(text);

        const date = text.split('.').reverse().join('-');
        if (isAvailable(date)) return setDate(date);
        input.value = text;
        input.setCustomValidity(S.wrongDate);
    };

    find('calendar').append($('calendar').content.cloneNode(true));
    find('prev-month').onclick = () => showMonth(getMonth(month, -1));
    find('next-month').onclick = () => showMonth(getMonth(month, 1));

    // 5 января 1970 года был понедельник
    find('weekdays').append(...[4, 5, 6, 7, 8, 9, 10].map(day => create('span', '', formatDay(day, {weekday: 'short'}))));

    return (date, newOptions) => {
        options = newOptions;
        setDate(date);
    };
};

// 7. Новый долг

const newForm = $('new-form');

const showNewDate = createCalendar(newForm);

const renderNew = () => showNewDate(newForm.date.value || getToday(), {min: '', max: getToday()});

newForm.onsubmit = async e => {
    e.preventDefault();
    const {name, sum, currency, rate, date} = Object.fromEntries(new FormData(newForm));
    const data = await change('create', {name, currency, event: {date, sum: +sum, rate: +rate}});
    if (!data) return;

    newForm.reset();
    newForm.date.value = ''; // скрытое поле reset не очищает
    location.replace(`#${data.id}`);
};

// 8. Страница долга

const renderDebt = () => {
    const mine = isMine(debt);
    sums = getHistory(debt.events);

    $('debt-name').value = state.token ? getName(debt) : `${getName(debt)} ${S.remembers}`;
    $('debt-name').classList.toggle('guest', !state.token);
    $('debt-name').readOnly = !mine;
    $('debt-sum').textContent = getSumText(sums.at(-1), debt.currency);
    $('debt-info').replaceChildren(
        create('span', 'help small', getRateText(getRate(debt))),
        create('span', 'help small', `${S.since} ${getDateText(debt.events[0].date)}`));

    renderInvite('share', debt.borrower ? `${S.seenBy} ${debt.borrower.name}` : S.invite);
    $('invite').classList.toggle('seen', !!debt.borrower);

    show('actions', mine && sums.at(-1));
    show('invite', mine);
    show('remove', mine || state.token && !sums.at(-1)); // должник убирает у себя только погашенный долг
    show('debt-back', state.token);
    show('keep', !state.token);

    renderEvents();
    renderChart();
};

const LAST_EVENTS = 10;
let showAll; // показаны ли записи старше последних десяти

const renderEvents = () => {
    const events = sortEvents(debt.events).reverse();
    $('events').replaceChildren(...events.slice(0, showAll ? events.length : LAST_EVENTS).map(getEventRow));
    show('more', !showAll && events.length > LAST_EVENTS);
};

$('more').onclick = () => {
    showAll = true;
    renderEvents();
};

const EVENT_TITLES = {loan: S.loan, pay: S.paid, increase: S.increased, rate: S.rate};

// Зеленым — деньги, которые пришли к тому, кто смотрит, красным — которые ушли
const LENDER_COLORS = {pay: 'green', increase: 'red'};
const BORROWER_COLORS = {pay: 'red', increase: 'green'};

const getEventType = event => event === debt.events[0] ? 'loan' : !event.sum ? 'rate' : event.sum < 0 ? 'pay' : 'increase';

// Кнопка со значком: имя значка, класса и подписи совпадают
const createButton = (name, onclick) => {
    const button = create('button', name);
    button.innerHTML = getIcon(name);
    button.ariaLabel = S[name];
    button.onclick = onclick;
    return button;
};

// Открытой остается только одна запись истории
const closeRows = except => {
    for (const row of $('events').children) if (row !== except) row.scrollTo({left: 0, behavior: 'smooth'});
};

const getEventRow = event => {
    const type = getEventType(event);
    const color = (isMine(debt) ? LENDER_COLORS : BORROWER_COLORS)[type] ?? '';
    const values = [];
    if (event.sum) values.push(getSumText(Math.abs(event.sum), debt.currency));
    if (event.rate !== undefined) values.push(getRateText(event.rate));

    const line = create('div', 'line',
        create('span', color, EVENT_TITLES[type], create('div', 'help tiny', getDateText(event.date))),
        create('span', 'gap', ...values.map(text => create('span', `mono ${color}`, text))));
    if (!isMine(debt)) return line;

    const row = create('div', 'swipe', line, createButton('edit', () => openDialog(type, event)));
    if (type !== 'loan') row.append(createButton('delete', () => change('edit', {id: debt.id, old: event})));

    // Мышью не смахнуть, поэтому кнопки открываются и нажатием
    line.onclick = () => row.scrollTo({left: row.scrollLeft ? 0 : row.scrollWidth, behavior: 'smooth'});
    row.onpointerdown = row.onwheel = () => closeRows(row);
    return row;
};

$('debt-name').onchange = async () => {
    const name = $('debt-name').value.trim();
    if (name) await change('rename', {id: debt.id, name});
    renderPage(); // вернет прежнее имя, если новое пустое или не сохранилось
};

$('remove').onclick = () => {
    const [action, question] = isMine(debt) ? ['remove', S.removeQuestion] : ['leave', S.leaveQuestion];
    if (confirm(question)) change(action, {id: debt.id});
};

// 9. Приглашение должника

const renderInvite = (icon, text) => {
    $('invite').innerHTML = getIcon(icon);
    $('invite').title = text; // подсказка для мыши и имя кнопки
};

$('invite').onclick = async () => {
    debt.key ??= crypto.randomUUID(); // когда должник войдет, сервер удалит ключ, и ссылка станет новой
    const url = `${APP_URL}#invite=${debt.id}.${debt.key}`;
    // Не ждем ответа: окно «Поделиться» открывается только сразу после нажатия
    const saving = change('share', {id: debt.id, key: debt.key});
    if (navigator.share) return navigator.share({url}).catch(() => {});
    await navigator.clipboard.writeText(url);
    await saving;
    renderInvite('check', S.copied);
};

const getInvite = () => {
    const [id, key] = sessionStorage.getItem(INVITE_KEY).split('.');
    return {id, key};
};

// Без входа долг можно только посмотреть, а после входа он остается в списке должника
const openInvite = async () => {
    const invite = getInvite();
    if (state.token) history.replaceState(null, '', `#${invite.id}`);

    const data = await change(state.token ? 'accept' : 'view', invite);
    if (!data) return renderPage();
    if (!state.token) return;

    sessionStorage.removeItem(INVITE_KEY);
    if (data.expired) alert(S.expired);
};

// 10. График

const chart = $('chart');
const MIN_SPAN = 14; // сильнее двух недель не увеличиваем

let maxSum;
let last; // последний день, считая от начала долга
let from; // видимый отрезок: первый день
let span; // и длина в днях

const clamp = (value, min, max) => Math.min(Math.max(value, min), max);
const getChartY = sum => 100 - sum / maxSum * 95; // в процентах от высоты, сверху небольшой запас
const getChartDate = i => getDateText(toDate(toDay(debt.events[0].date) + Math.min(Math.round(i), sums.length - 1)));

// Линия рисуется один раз целиком, а масштаб и сдвиг меняют только viewBox.
// Последний день повторяется, чтобы линия была и у долга, взятого сегодня
const renderChart = () => {
    maxSum = Math.max(...sums);
    const path = [...sums, sums.at(-1)].map((sum, i) => `${i} ${getChartY(sum)}`).join('L');
    $('line').setAttribute('d', `M${path}`);
    $('area').setAttribute('d', `M0 100L${path}V100`);

    last = sums.length - 1 || 1;
    from = 0;
    span = last;
    renderView();
    hideCursor();
};

const renderView = () => {
    chart.firstElementChild.setAttribute('viewBox', `${from} 0 ${span} 100`);
    $('chart-dates').firstElementChild.textContent = getChartDate(from);
    $('chart-dates').lastElementChild.textContent = getChartDate(from + span);
};

// Положение на экране в долях ширины графика
const getShare = x => {
    const {left, width} = chart.getBoundingClientRect();
    return clamp((x - left) / width, 0, 1);
};

// День, который был под точкой before, оказывается под точкой after
const moveView = (before, after, scale) => {
    const day = from + getShare(before) * span;
    span = clamp(span * scale, Math.min(MIN_SPAN, last), last);
    from = clamp(day - getShare(after) * span, 0, last - span);
    renderView();
};

const setChartLabel = i => $('chart-label').textContent = `${getChartDate(i)} — ${getSumText(sums[i], debt.currency)}`;

const showCursor = x => {
    const i = Math.min(Math.round(from + getShare(x) * span), sums.length - 1);
    $('cursor').style.left = `${(i - from) / span * 100}%`;
    $('cursor').style.top = `${getChartY(sums[i])}%`;
    show('cursor', true);
    setChartLabel(i);
};

const hideCursor = () => {
    show('cursor', false);
    setChartLabel(sums.length - 1);
};

const fingers = new Map(); // касания графика: id и положение
const getCenter = xs => xs.reduce((sum, x) => sum + x, 0) / xs.length;
const getDistance = xs => xs.length > 1 ? Math.max(Math.abs(xs[0] - xs[1]), 1) : 1;

chart.onpointerdown = e => {
    fingers.set(e.pointerId, e.clientX);
    showCursor(e.clientX);
};

chart.onpointermove = e => {
    if (fingers.has(e.pointerId)) {
        const before = [...fingers.values()];
        fingers.set(e.pointerId, e.clientX);
        const after = [...fingers.values()];
        moveView(getCenter(before), getCenter(after), getDistance(before) / getDistance(after));
    }
    if (fingers.size > 1) hideCursor();
    else showCursor(e.clientX);
};

chart.onpointerup = chart.onpointercancel = e => fingers.delete(e.pointerId);
chart.onpointerleave = e => {
    fingers.delete(e.pointerId);
    hideCursor();
};

// Тачпад: щипок приходит как прокрутка с ctrlKey, сдвиг — как прокрутка вбок
chart.onwheel = e => {
    if (!e.ctrlKey && Math.abs(e.deltaX) <= Math.abs(e.deltaY)) return;
    e.preventDefault();
    if (e.ctrlKey) moveView(e.clientX, e.clientX, 1.01 ** e.deltaY);
    else moveView(e.clientX + e.deltaX, e.clientX, 1);
    showCursor(e.clientX);
};

// 11. Шторка события: новое или изменение старого

const dialog = $('dialog');
const dialogForm = $('dialog-form');

// После списания сумма не должна уйти в минус ни в один из следующих дней. Списанный рубль уменьшает ее
// и на проценты, которые он принес бы к этому дню, поэтому делим на то, во что он бы вырос
const getMaxPay = (events, date) => {
    const from = toDay(date) - toDay(events[0].date);
    const growth = getHistory([...events.map(({date, rate}) => ({date, rate})), {date, sum: 1}]).slice(from);
    return Math.round(Math.min(...getHistory(events).slice(from).map((sum, i) => sum / growth[i])));
};

const showDialogDate = createCalendar(dialogForm);

const openDialog = (type, event) => {
    const {sum, rate} = dialogForm;
    const others = debt.events.filter(e => e !== event);
    const isLoan = type === 'loan';
    const isPay = type === 'pay';

    $('dialog-title').textContent = event ? EVENT_TITLES[type] : S[type];
    show('all', isPay);

    // Отключенные поля скрыты
    sum.disabled = type === 'rate';
    rate.disabled = isPay || type === 'increase';
    sum.value = Math.abs(event?.sum) || '';
    rate.value = (event?.rate ?? getRate(debt)) || ''; // пустое поле — 0 процентов

    // Выдача долга всегда раньше остальных событий
    showDialogDate(event?.date ?? getToday(), {
        min: isLoan ? '' : debt.events[0].date,
        max: isLoan && others.length ? sortEvents(others)[0].date : getToday(),
        onSelect: date => sum.max = isPay ? getMaxPay(others, date) : ''
    });

    dialogForm.onsubmit = () => {
        const newEvent = {date: dialogForm.date.value};
        if (!sum.disabled) newEvent.sum = isPay ? -sum.value : +sum.value;
        if (!rate.disabled) newEvent.rate = +rate.value;
        closeRows(); // кнопки плавно уезжают, пока изменение сохраняется
        change(event ? 'edit' : 'add', {id: debt.id, old: event, event: newEvent});
    };
    dialog.showModal();
};

$('pay').onclick = () => openDialog('pay');
$('increase').onclick = () => openDialog('increase');
$('change-rate').onclick = () => openDialog('rate');

$('all').onclick = () => dialogForm.sum.value = dialogForm.sum.max;
$('cancel').onclick = () => dialog.close();
// Нажатие мимо шторки. Без фигурных скобок обработчик вернул бы false и отменил нажатие на OK
dialog.onclick = e => {
    if (e.target === dialog) dialog.close();
};

// 12. Навигация: # — список, #new — новый долг, #id — долг, #invite=id.ключ — долг по ссылке

const renderLogin = () => $('about').textContent = sessionStorage.getItem(INVITE_KEY) ? S.invited : S.about;

const PAGES = {login: renderLogin, list: renderList, new: renderNew, debt: renderDebt};

const renderPage = () => {
    const id = location.hash.match(/[\w-]{36}/)?.[0];
    debt = state.debts.find(d => d.id === id);
    const page = debt ? 'debt' : !state.token ? 'login' : location.hash === '#new' ? 'new' : 'list';

    for (const name in PAGES) show(`${name}-page`, name === page);
    PAGES[page]();
};

// После входа Яндекс возвращает с #access_token=..., а Google — с #id_token=...
const openHash = () => {
    const params = new URLSearchParams(location.hash.slice(1));
    const token = params.get('access_token') ?? params.get('id_token');
    // Берем только номер и ключ: при пересылке к ссылке может приклеиться текст
    const invite = location.hash.match(/invite=([\w-]{36}(\.[\w-]{36})?)/)?.[1];

    if (token) {
        state = {...NO_STATE, token};
        history.replaceState(null, '', '#');
    }
    if (invite) sessionStorage.setItem(INVITE_KEY, invite);
    showAll = false;

    // Без входа ждем долг, иначе перед ним мелькнет экран входа
    if (state.token || !invite) renderPage();
    if (invite || state.token && sessionStorage.getItem(INVITE_KEY)) openInvite();
};

window.onhashchange = () => {
    dialog.close();
    openHash();
    scrollTo(0, 0);
};

// Приложение могли открыть на следующий день, тогда суммы уже другие
document.onvisibilitychange = () => {
    if (document.hidden) return;
    renderPage();
    sync();
};

// 13. Запуск

document.documentElement.lang = language;
document.querySelectorAll('[data-i18n]').forEach(e => e.textContent = S[e.dataset.i18n]);
document.querySelectorAll('[data-i18n-placeholder]').forEach(e => e.placeholder = S[e.dataset.i18nPlaceholder]);
document.querySelectorAll('[data-i18n-aria-label]').forEach(e => e.ariaLabel = S[e.dataset.i18nAriaLabel]);

$('logout').onclick = () => {
    request('logout').catch(() => {}); // без сети выходим только на этом устройстве
    logout();
};

const getLoginUrl = (url, params) => `${url}?${new URLSearchParams({redirect_uri: APP_URL, ...params})}`;

$('yandex').href = getLoginUrl('https://oauth.yandex.ru/authorize', {client_id: YANDEX_ID, response_type: 'token'});
$('google').href = getLoginUrl('https://accounts.google.com/o/oauth2/v2/auth', {
    client_id: GOOGLE_ID, response_type: 'id_token', scope: 'openid profile', prompt: 'select_account',
    nonce: Date.now() // без него Google не отвечает
});

openHash();
sync();
navigator.serviceWorker?.register('sw.js');
