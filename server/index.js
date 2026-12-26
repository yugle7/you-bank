// Облачная функция: POST {token, action, ...}, в ответ {me, debts}.
// Долг лежит в debts/<id>.json, а пустой файл users/<userId>/<id> отмечает, что пользователь в нем участвует.
// Переменные окружения: BUCKET и CLIENT_ID (приложение в Яндекс OAuth)

const {BUCKET, CLIENT_ID} = process.env;

const answer = (statusCode, data) => ({
    statusCode,
    headers: {'Access-Control-Allow-Origin': '*', 'Content-Type': 'application/json'},
    body: JSON.stringify(data)
});

const getMe = async token => {
    const res = await fetch('https://login.yandex.ru/info', {headers: {Authorization: `OAuth ${token}`}});
    if (!res.ok) return null;
    const user = await res.json();
    // Токен, выданный другому приложению, не подходит
    return user.client_id === CLIENT_ID ? {id: user.id, name: user.real_name || user.login} : null;
};

const getStorage = iamToken => {
    const request = async (path, method = 'GET', body) => {
        const res = await fetch(`https://storage.yandexcloud.net/${BUCKET}${path}`, {
            method, body, headers: {Authorization: `Bearer ${iamToken}`}
        });
        if (!res.ok) throw new Error(`${method} ${path}: ${res.status}`);
        return res.text();
    };
    const debtPath = id => `/debts/${encodeURIComponent(id)}.json`;
    const markPath = (userId, id) => `/users/${userId}/${id}`;

    return {
        getDebt: async id => JSON.parse(await request(debtPath(id))),
        saveDebt: debt => request(debtPath(debt.id), 'PUT', JSON.stringify(debt)),
        removeDebt: id => request(debtPath(id), 'DELETE'),
        mark: (userId, id) => request(markPath(userId, id), 'PUT', ''),
        unmark: (userId, id) => request(markPath(userId, id), 'DELETE'),
        getIds: async userId => {
            const xml = await request(`/?list-type=2&prefix=users/${userId}/`);
            return [...xml.matchAll(/<Key>[^<]*\/([^<]+)<\/Key>/g)].map(match => match[1]);
        }
    };
};

const toEvent = ({date, sum, rate}) => ({date, sum, rate});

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

    // Ссылка-приглашение одноразовая: после подключения должника другой человек по ней не войдет
    accept: async (storage, me, {id}) => {
        const debt = await storage.getDebt(id).catch(error => {
            if (!error.message.endsWith('404')) throw error;
        });
        if (!debt) return {expired: true};
        if (debt.lender.id === me.id) return {id};
        if (debt.borrower?.id !== me.id) {
            if (debt.borrower && !debt.open) return {expired: true};
            if (debt.borrower) await storage.unmark(debt.borrower.id, id);

            debt.borrower = me;
            delete debt.open;
            await storage.saveDebt(debt);
        }
        await storage.mark(me.id, id);
        return {id};
    },

    // Кредитор отправляет ссылку повторно: следующий, кто ее откроет, заменит прежнего должника
    reopen: async (storage, me, {id}) => {
        const debt = await getMyDebt(storage, me, id);
        debt.open = true;
        await storage.saveDebt(debt);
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

        await storage.unmark(me.id, id);
        delete debt.borrower;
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

    const me = await getMe(token);
    if (!me) return answer(401, {});

    const storage = getStorage(context.token.access_token);
    const result = await actions[action](storage, me, params);
    const ids = await storage.getIds(me.id);
    return answer(200, {me, debts: await Promise.all(ids.map(storage.getDebt)), ...result});
};
