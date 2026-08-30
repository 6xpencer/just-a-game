/**
 * Bridges a tiny, readonly desktop API into the game page.
 *  - __DESKTOP__  → hides the web-only ".exe download" row in the menu
 *  - __MP_BASE__  → NetClient connects to the bundled local relay
 *                   instead of the web gateway (see src/game/net.ts)
 */
const { contextBridge } = require('electron');

contextBridge.exposeInMainWorld('__DESKTOP__', true);
contextBridge.exposeInMainWorld('__MP_BASE__', 'http://127.0.0.1:31313');
