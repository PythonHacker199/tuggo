// Runs in the sandboxed window before the page. Exposes exactly the functions
// in TuggoBridge as `window.tuggo` – no ipcRenderer, no Node.js, no generic
// "send anything" function.

import { contextBridge, ipcRenderer } from 'electron';
import type { IpcRendererEvent } from 'electron';
import { CH } from './protocol.ts';
import type { ActionId, Answer, LogLine, Prompt, Snapshot, TuggoBridge } from './protocol.ts';

const bridge: TuggoBridge = {
  state: () => ipcRenderer.invoke(CH.state),
  openFolder: () => ipcRenderer.invoke(CH.openFolder),
  run: (action: ActionId, arg?: string) => ipcRenderer.invoke(CH.run, action, arg),
  diff: (file?: string) => ipcRenderer.invoke(CH.diff, file),
  history: () => ipcRenderer.invoke(CH.history),
  showFolder: () => ipcRenderer.invoke(CH.showFolder),
  answer: (id: number, answer: Answer) => ipcRenderer.invoke(CH.answer, id, answer),
  ready: () => ipcRenderer.send(CH.ready),
  onLog(listener) {
    ipcRenderer.on(CH.log, (_e: IpcRendererEvent, line: LogLine) => listener(line));
  },
  onPrompt(listener) {
    ipcRenderer.on(CH.prompt, (_e: IpcRendererEvent, id: number, prompt: Prompt) => listener(id, prompt));
  },
  onChanged(listener) {
    ipcRenderer.on(CH.changed, (_e: IpcRendererEvent, snapshot: Snapshot) => listener(snapshot));
  },
};

contextBridge.exposeInMainWorld('tuggo', bridge);
