"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
const electron_1 = require("electron");
electron_1.contextBridge.exposeInMainWorld('gate', {
    recheck: () => electron_1.ipcRenderer.invoke('accessibility:recheck'),
    openSettings: () => electron_1.ipcRenderer.invoke('accessibility:open-settings'),
    restart: () => electron_1.ipcRenderer.invoke('accessibility:restart'),
    onGranted: (cb) => {
        const handler = () => cb();
        electron_1.ipcRenderer.on('accessibility:granted', handler);
        return () => electron_1.ipcRenderer.removeListener('accessibility:granted', handler);
    },
    onShowRestart: (cb) => {
        const handler = () => cb();
        electron_1.ipcRenderer.on('accessibility:show-restart', handler);
        return () => electron_1.ipcRenderer.removeListener('accessibility:show-restart', handler);
    },
});
electron_1.contextBridge.exposeInMainWorld('permissions', {
    recheck: () => electron_1.ipcRenderer.invoke('permissions:recheck'),
    openSettings: () => electron_1.ipcRenderer.invoke('permissions:open-settings'),
    skip: () => electron_1.ipcRenderer.invoke('permissions:skip'),
    restart: () => electron_1.ipcRenderer.invoke('permissions:restart'),
    onRender: (cb) => {
        const handler = (_e, data) => cb(data);
        electron_1.ipcRenderer.on('permissions:render', handler);
        return () => electron_1.ipcRenderer.removeListener('permissions:render', handler);
    },
    onGranted: (cb) => {
        const handler = () => cb();
        electron_1.ipcRenderer.on('permissions:granted', handler);
        return () => electron_1.ipcRenderer.removeListener('permissions:granted', handler);
    },
    onShowRestart: (cb) => {
        const handler = (_e, data) => cb(data);
        electron_1.ipcRenderer.on('permissions:show-restart', handler);
        return () => electron_1.ipcRenderer.removeListener('permissions:show-restart', handler);
    },
});
