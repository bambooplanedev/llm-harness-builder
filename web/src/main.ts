import { createApp, watchEffect } from 'vue'
import App from './App.vue'
import { lang, initialLang, readLang } from './i18n'
import { setFilm } from './film'
import '@fontsource/ibm-plex-sans/latin-400.css'
import '@fontsource/ibm-plex-sans/cyrillic-400.css'
import '@fontsource/ibm-plex-sans/latin-500.css'
import '@fontsource/ibm-plex-sans/cyrillic-500.css'
import '@fontsource/ibm-plex-sans/latin-600.css'
import '@fontsource/ibm-plex-sans/cyrillic-600.css'
import '@fontsource/ibm-plex-mono/latin-400.css'
import '@fontsource/ibm-plex-mono/latin-500.css'
import '@fontsource/ibm-plex-mono/cyrillic-400.css'
import '@fontsource/ibm-plex-mono/cyrillic-500.css'
import '@fontsource/ibm-plex-mono/latin-600.css'
import '@fontsource/ibm-plex-mono/cyrillic-600.css'
import './style.css'
lang.value = initialLang(readLang(), navigator.language)
watchEffect(() => { document.documentElement.lang = lang.value })
setFilm(new URLSearchParams(location.search).get('film') === '1')
createApp(App).mount('#app')
