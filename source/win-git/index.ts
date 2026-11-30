import windowRegister from '@common/modules/window-register'
import { createApp } from 'vue'
import { createPinia } from 'pinia'
import App from './App.vue'

windowRegister().then(() => {
  // Like the other renderer entry points, Vue SFC types are supplied by vue-tsc.
  // eslint-disable-next-line @typescript-eslint/no-unsafe-argument
  createApp(App).use(createPinia()).mount('#app')
  window.ipc.on('shortcut', (_event, shortcut) => {
    if (shortcut === 'close-window') {
      window.ipc.send('window-controls', { command: 'win-close' })
    }
  })
}).catch(err => console.error(err))
