const CACHE = 'you-bank';

const URLS = [
    './',
    'privacy.html',
    'style.css',
    'data.js',
    'script.js',
    'sprite.svg',
    'favicon.svg',
    'manifest.webmanifest',
    'icons/icon-192.png',
    'icons/icon-512.png',
    'icons/icon-192-maskable.png',
    'icons/icon-512-maskable.png'
];

const install = async () => {
    const cache = await caches.open(CACHE);
    await cache.addAll(URLS.map(url => new Request(url, {cache: 'reload'})));
    await self.skipWaiting();
};

// Сначала сеть, без сети — кеш, поэтому после публикации версию менять не нужно.
// no-cache: браузер сверяется с сервером, а не берет старый файл из своего кеша
const load = async request => {
    const cache = await caches.open(CACHE);
    try {
        const response = await fetch(request, {cache: 'no-cache'});
        if (response.ok) await cache.put(request, response.clone());
        return response;
    } catch {
        return await cache.match(request, {ignoreSearch: true}) ?? Response.error();
    }
};

self.addEventListener('install', e => e.waitUntil(install()));
self.addEventListener('activate', e => e.waitUntil(self.clients.claim()));

self.addEventListener('fetch', e => {
    // Запросы к облачной функции идут мимо кеша
    if (e.request.method === 'GET' && new URL(e.request.url).origin === location.origin) e.respondWith(load(e.request));
});
