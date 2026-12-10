self.addEventListener('push', (event) => {
  let message
  try {
    message = event.data?.json()
  } catch {
    return
  }
  const url = new URL(
    typeof message?.url === 'string' ? message.url : '/dashboard/',
    self.location.origin,
  )
  event.waitUntil(
    self.registration.showNotification(message?.title || 'AgentPublish', {
      body: message?.body || 'A new post is available.',
      icon: '/icon-192.png',
      data: {
        url: url.origin === self.location.origin ? url.href : self.location.origin + '/dashboard/',
      },
    }),
  )
})
self.addEventListener('notificationclick', (event) => {
  event.notification.close()
  const url = new URL(event.notification.data?.url || '/dashboard/', self.location.origin)
  if (url.origin === self.location.origin) event.waitUntil(self.clients.openWindow(url.href))
})
