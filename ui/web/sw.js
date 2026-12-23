// Keep a complete copy of the app on the device, so it opens without a
// connection. build.mjs fills in the version and the file list.
const prefix = 'written-app-'
const cacheName = prefix + '__VERSION__'
const files = __FILES__

self.addEventListener('install', (event) => {
  // addAll is all or nothing. A dropped connection keeps the previous copy.
  event.waitUntil(
    caches
      .open(cacheName)
      .then((cache) => cache.addAll(files.map((file) => new Request(file, { cache: 'reload' }))))
      .then(() => self.skipWaiting()),
  )
})
self.addEventListener('activate', (event) => {
  // Other sites on the same github.io address share this storage.
  event.waitUntil(
    caches
      .keys()
      .then((names) =>
        Promise.all(
          names
            .filter((name) => name.startsWith(prefix) && name !== cacheName)
            .map((name) => caches.delete(name)),
        ),
      )
      .then(() => self.clients.claim()),
  )
})
self.addEventListener('fetch', (event) => {
  if (event.request.method !== 'GET') return
  event.respondWith(
    caches
      .open(cacheName)
      .then((cache) => cache.match(event.request, { ignoreSearch: true }))
      .then((saved) => saved ?? fetch(event.request)),
  )
})
