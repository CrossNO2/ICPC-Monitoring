import {contextBridge, ipcRenderer} from 'electron';
const methods = ['login','logout','exitSubmit','exitCancel','exitEmergency','profile','state','view','standings','screenSources','screenRespond','screenStop','discovery'] as const;
contextBridge.exposeInMainWorld('contest', Object.fromEntries([
  ...methods.map(method => [method, (value?: unknown) => ipcRenderer.invoke(`contest:${method}`, value)]),
  ['subscribe', (callback: (value: unknown) => void) => { const listener = (_event: unknown, value: unknown) => callback(value); ipcRenderer.on('contest:update',listener); return () => ipcRenderer.removeListener('contest:update',listener); }]
]));

contextBridge.exposeInMainWorld('roles',{choose:(role:unknown)=>ipcRenderer.invoke('role:choose',role)});
