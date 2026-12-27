// Облачная функция: POST {token, action, ...}, в ответ {me, debts}.
// Долг лежит в debts/<id>.json, а пустой файл users/<userId>/<id> отмечает, что пользователь в нем участвует.
// Файл sessions/<token>.json хранит пользователя, который вошел через Google.
// Переменные окружения: BUCKET и CLIENT_ID (приложение в Яндекс OAuth)

const {BUCKET, CLIENT_ID} = process.env;
const GOOGLE_ID = '912721990024-tl9eak415l5vqfaorrum0cmt4voog5lc.apps.googleusercontent.com'; // приложение в Google

const answer = (statusCode, data) => ({
    statusCode,
    headers: {'Access-Control-Allow-Origin': '*', 'Content-Type': 'application/json'},
    body: JSON.stringify(data)
});

// Токен, выданный другому приложению, не подходит
const getYandexUser = async token => {
    const res = await fetch('https://login.yandex.ru/info', {headers: {Authorization: `OAuth ${token}`}});
    if (!res.ok) return null;
    const user = await res.json();
    return user.client_id === CLIENT_ID ? {id: user.id, name: user.real_name || user.login} : null;
};

const getGoogleUser = async token => {
    const res = await fetch(`https://oauth2.googleapis.com/tokeninfo?id_token=${encodeURIComponent(token)}`);
    if (!res.ok) return null;
    const user = await res.json();
    return user.aud === GOOGLE_ID ? {id: `google-${user.sub}`, name: user.name} : null;
};

const isGoogle = token => token.startsWith('eyJ'); // так начинается любой JWT
const isSession = token => token.startsWith('session-');

const getMe = (storage, token) => {
    if (isGoogle(token)) return getGoogleUser(token);
    if (isSession(token)) return storage.getUser(token);
    return getYandexUser(token);
};

const getStorage = iamToken => {
    const request = async (path, method = 'GET', body) => {
        const res = await fetch(`https://storage.yandexcloud.net/${BUCKET}${path}`, {
            method, body, headers: {Authorization: `Bearer ${iamToken}`}
        });
        if (res.status === 404 && method === 'GET') return null;
        if (!res.ok) throw new Error(`${method} ${path}: ${res.status}`);
        return res.text();
    };
    const debtPath = id => `/debts/${encodeURIComponent(id)}.json`;
    const sessionPath = token => `/sessions/${encodeURIComponent(token)}.json`;
    const markPath = (userId, id) => `/users/${userId}/${id}`;

    return {
        getDebt: async id => JSON.parse(await request(debtPath(id))),
        saveDebt: debt => request(debtPath(debt.id), 'PUT', JSON.stringify(debt)),
        removeDebt: id => request(debtPath(id), 'DELETE'),
        getUser: async token => JSON.parse(await request(sessionPath(token))),
        saveUser: (token, user) => request(sessionPath(token), 'PUT', JSON.stringify(user)),
        removeUser: token => request(sessionPath(token), 'DELETE'),
        mark: (userId, id) => request(markPath(userId, id), 'PUT', ''),
        unmark: (userId, id) => request(markPath(userId, id), 'DELETE'),
        getIds: async userId => {
            const xml = await request(`/?list-type=2&prefix=users/${userId}/`);
            return [...xml.matchAll(/<Key>[^<]*\/([^<]+)<\/Key>/g)].map(match => match[1]);
        }
    };
};

const toEvent = ({date, sum, rate}) => ({date, sum, rate});

// Должник не получает ключ ссылки, номер кредитора и имя, под которым его записал кредитор
const toBorrower = ({id, lender, currency, events}) => ({id, lender: {name: lender.name}, currency, events});

// Ссылка-приглашение содержит номер долга и ключ. Она действует, пока должник по ней не вошел
const hasAccess = (debt, key) => !!debt?.key && debt.key === key;

const removeBorrower = async (storage, debt) => {
    await storage.unmark(debt.borrower.id, debt.id);
    delete debt.borrower;
};

// Долг по ссылке, без входа. Прежний должник с этого момента его не видит
const view = async (storage, {id, key}) => {
    const debt = await storage.getDebt(id);
    if (!hasAccess(debt, key)) return {me: null, debts: []};

    if (debt.borrower) {
        await removeBorrower(storage, debt);
        await storage.saveDebt(debt);
    }
    return {me: null, debts: [toBorrower(debt)]};
};

const actions = {
    list: () => {},

    create: async (storage, me, {name, currency, event}) => {
        const id = crypto.randomUUID();
        await storage.saveDebt({id, lender: me, name, currency, events: [toEvent(event)]});
        await storage.mark(me.id, id);
        return {id};
    },

    rename: async (storage, me, {id, name}) => {
        const debt = await getMyDebt(storage, me, id);
        debt.name = name;
        await storage.saveDebt(debt);
    },

    add: async (storage, me, {id, event}) => {
        const debt = await getMyDebt(storage, me, id);
        debt.events.push(toEvent(event));
        await storage.saveDebt(debt);
    },

    // Кредитор отправляет ссылку
    share: async (storage, me, {id, key}) => {
        const debt = await getMyDebt(storage, me, id);
        debt.key = key;
        await storage.saveDebt(debt);
    },

    // Должник вошел и сохраняет долг у себя, после этого ссылка больше не действует
    accept: async (storage, me, {id, key}) => {
        const debt = await storage.getDebt(id);
        if (debt?.lender.id === me.id) return {};
        if (debt?.borrower?.id !== me.id) {
            if (!hasAccess(debt, key)) return {expired: true};
            if (debt.borrower) await removeBorrower(storage, debt);

            debt.borrower = me;
            delete debt.key;
            await storage.saveDebt(debt);
        }
        await storage.mark(me.id, id);
    },

    // Без event событие удаляется. Ищем его по содержимому: на другом устройстве историю могли изменить
    edit: async (storage, me, {id, old, event}) => {
        const debt = await getMyDebt(storage, me, id);
        const key = JSON.stringify(toEvent(old));
        const index = debt.events.findIndex(e => JSON.stringify(toEvent(e)) === key);
        if (index < 0) throw new Error('Событие не найдено');

        debt.events.splice(index, 1, ...(event ? [toEvent(event)] : []));
        await storage.saveDebt(debt);
    },

    // Должник убирает долг только у себя, у кредитора долг остается
    leave: async (storage, me, {id}) => {
        const debt = await storage.getDebt(id);
        if (debt.borrower?.id !== me.id) throw new Error('Чужой долг');

        await removeBorrower(storage, debt);
        await storage.saveDebt(debt);
    },

    remove: async (storage, me, {id}) => {
        const debt = await getMyDebt(storage, me, id);
        await storage.unmark(me.id, id);
        if (debt.borrower) await storage.unmark(debt.borrower.id, id);
        await storage.removeDebt(id);
    }
};

// Менять долг может только кредитор
const getMyDebt = async (storage, me, id) => {
    const debt = await storage.getDebt(id);
    if (debt.lender.id !== me.id) throw new Error('Чужой долг');
    return debt;
};

exports.handler = async (event, context) => {
    const body = event.isBase64Encoded ? Buffer.from(event.body, 'base64').toString() : event.body;
    const {token, action, ...params} = JSON.parse(body);

    const storage = getStorage(context.token.access_token);

    if (action === 'logout') {
        if (isSession(token)) await storage.removeUser(token);
        return answer(200, {});
    }
    if (action === 'view') return answer(200, await view(storage, params));

    const me = await getMe(storage, token);
    if (!me) return answer(401, {});

    const result = await actions[action](storage, me, params);
    const ids = await storage.getIds(me.id);
    const debts = (await Promise.all(ids.map(storage.getDebt)))
        .filter(Boolean) // долг могли только что удалить
        .map(debt => debt.lender.id === me.id ? debt : toBorrower(debt));
    if (!isGoogle(token)) return answer(200, {me, debts, ...result});

    // Токен Google действует час, поэтому в ответ приложение получает собственный, бессрочный
    const session = `session-${crypto.randomUUID()}`;
    await storage.saveUser(session, me);
    return answer(200, {me, debts, token: session, ...result});
};
