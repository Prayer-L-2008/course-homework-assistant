import { contextBridge, ipcRenderer } from 'electron';
import { IPC } from '../shared/ipc';
import type { CourseAppApi, ListModelsPayload, SaveApiPayload, TestApiPayload } from '../shared/api';
import type { GenerationEvent } from '../shared/types';

function subscribe<T>(channel: string, callback: (payload: T) => void): () => void {
  const listener = (_event: Electron.IpcRendererEvent, payload: T) => callback(payload);
  ipcRenderer.on(channel, listener);
  return () => ipcRenderer.removeListener(channel, listener);
}

const api: CourseAppApi = {
  bootstrap: () => ipcRenderer.invoke(IPC.bootstrap),
  auth: {
    openLogin: () => ipcRenderer.invoke(IPC.authOpenLogin),
    check: () => ipcRenderer.invoke(IPC.authCheck),
    logout: () => ipcRenderer.invoke(IPC.authLogout)
  },
  sync: {
    start: () => ipcRenderer.invoke(IPC.syncStart),
    cancel: () => ipcRenderer.invoke(IPC.syncCancel)
  },
  api: {
    save: (payload: SaveApiPayload) => ipcRenderer.invoke(IPC.apiSave, payload),
    test: (payload: TestApiPayload) => ipcRenderer.invoke(IPC.apiTest, payload),
    listModels: (payload: ListModelsPayload) => ipcRenderer.invoke(IPC.apiListModels, payload),
    clearKey: () => ipcRenderer.invoke(IPC.apiClearKey)
  },
  generation: {
    start: (request) => ipcRenderer.invoke(IPC.generationStart, request),
    resume: (request) => ipcRenderer.invoke(IPC.generationResume, request),
    cancel: () => ipcRenderer.invoke(IPC.generationCancel),
    list: () => ipcRenderer.invoke(IPC.generationList),
    get: (generationId: string) => ipcRenderer.invoke(IPC.generationGet, generationId)
  },
  library: {
    get: () => ipcRenderer.invoke(IPC.libraryGet),
    loadAssignments: (request) => ipcRenderer.invoke(IPC.libraryLoadAssignments, request),
    loadQuestions: (request) => ipcRenderer.invoke(IPC.libraryLoadQuestions, request),
    readImage: (localPath: string) => ipcRenderer.invoke(IPC.libraryReadImage, localPath),
    openAttachment: (localPath: string) => ipcRenderer.invoke(IPC.libraryOpenAttachment, localPath),
    updateQuestion: (request) => ipcRenderer.invoke(IPC.questionUpdate, request)
  },
  settings: {
    chooseOutputDir: () => ipcRenderer.invoke(IPC.settingsChooseOutputDir),
    openOutputDir: () => ipcRenderer.invoke(IPC.settingsOpenOutputDir),
    openPath: (target: string) => ipcRenderer.invoke(IPC.settingsOpenPath, target),
    refreshCompiler: () => ipcRenderer.invoke(IPC.settingsRefreshCompiler)
  },
  site: {
    openBrowser: () => ipcRenderer.invoke(IPC.siteOpenBrowser),
    importCurrent: () => ipcRenderer.invoke(IPC.siteImportCurrent),
    clearData: () => ipcRenderer.invoke(IPC.siteClearData)
  },
  openExternal: (url: string) => ipcRenderer.invoke(IPC.openExternal, url),
  onSync: (callback) => subscribe(IPC.eventSync, callback),
  onAuth: (callback) => subscribe(IPC.eventAuth, callback),
  onGeneration: (callback) => subscribe<GenerationEvent>(IPC.eventGeneration, (payload) => callback(payload)),
  onLibrary: (callback) => subscribe(IPC.eventLibrary, callback)
};

contextBridge.exposeInMainWorld('courseApp', api);
