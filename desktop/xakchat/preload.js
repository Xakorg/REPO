/**
 * Xakteir Chat — preload bridge
 * Exposes two tiny, explicit APIs:
 *   window.xakchat        → used by the embedded web app
 *   window.quickReplyHost → used by the local quick-reply.html card
 */

const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('xakchat', {
  isDesktop: true,
  platform: process.platform,

  /** Ask the shell to surface a message notification (+ quick-reply card). */
  notify: (payload) => ipcRenderer.send('xakchat:notify', payload),

  /** Fires when the user replies from the quick-reply card. */
  onQuickReply: (callback) => {
    const handler = (_event, payload) => callback(payload);
    ipcRenderer.on('xakchat:quick-reply', handler);
    return () => ipcRenderer.removeListener('xakchat:quick-reply', handler);
  },

  openExternal: (url) => ipcRenderer.invoke('xakchat:open-external', url),
});

contextBridge.exposeInMainWorld('quickReplyHost', {
  /** The notification currently being shown (so a cold window can render it). */
  getNotification: () => ipcRenderer.invoke('xakchat:get-notification'),

  /** New/updated notification pushed while the card is open. */
  onNotification: (callback) => {
    ipcRenderer.on('xakchat:notification', (_event, payload) => callback(payload));
  },

  /** Send the typed reply back to the web app. */
  submit: (payload) => ipcRenderer.send('xakchat:quick-reply-submit', payload),

  close: () => ipcRenderer.send('xakchat:quick-reply-close'),
  openApp: () => ipcRenderer.send('xakchat:open-app'),
});
