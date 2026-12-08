// Every question PushPilot asks in VS Code goes through a Prompter: pickers,
// input boxes and modal approvals. The extension uses the real VS Code UI;
// the extension tests swap in a scripted one.

import * as vscode from 'vscode';
import type { Step } from '@pushpilot/core';
import { approveButton, stepDetail } from './present.ts';

export interface PickItem<T> {
  label: string;
  description?: string;
  value: T;
}

export interface Prompter {
  /** Resolves undefined when the user dismisses the picker. */
  pickOne<T>(title: string, items: PickItem<T>[], activeIndex: number): Promise<T | undefined>;
  pickMany<T>(title: string, items: PickItem<T>[]): Promise<T[] | undefined>;
  input(prompt: string, value?: string, validate?: (value: string) => string | null): Promise<string | undefined>;
  confirm(question: string): Promise<boolean>;
  /** Medium-risk step: a modal that shows the exact command. */
  approve(step: Step): Promise<boolean>;
  /** High risk: true only if the user typed `word` exactly. `step` is shown first when there is one. */
  confirmTyped(question: string, word: string, step?: Step): Promise<boolean>;
}

const TITLE = 'PushPilot';

export const windowPrompter: Prompter = {
  pickOne<T>(title: string, items: PickItem<T>[], activeIndex: number): Promise<T | undefined> {
    return new Promise((resolve) => {
      const picker = vscode.window.createQuickPick<vscode.QuickPickItem & { index: number }>();
      picker.title = TITLE;
      picker.placeholder = title;
      picker.ignoreFocusOut = true;
      picker.items = items.map((item, index) => ({ label: item.label, description: item.description, index }));
      const active = picker.items[activeIndex];
      if (active) picker.activeItems = [active];
      let accepted = false;
      picker.onDidAccept(() => {
        const chosen = picker.selectedItems[0] ?? picker.activeItems[0];
        accepted = true;
        picker.hide();
        resolve(chosen ? items[chosen.index]?.value : undefined);
      });
      picker.onDidHide(() => {
        picker.dispose();
        if (!accepted) resolve(undefined);
      });
      picker.show();
    });
  },

  async pickMany<T>(title: string, items: PickItem<T>[]): Promise<T[] | undefined> {
    const picked = await vscode.window.showQuickPick(
      items.map((item, index) => ({ label: item.label, description: item.description, index })),
      { title: TITLE, placeHolder: title, canPickMany: true, ignoreFocusOut: true },
    );
    return picked?.flatMap((p) => {
      const item = items[p.index];
      return item ? [item.value] : [];
    });
  },

  input(prompt, value, validate) {
    return Promise.resolve(vscode.window.showInputBox({
      title: TITLE,
      prompt,
      value,
      ignoreFocusOut: true,
      validateInput: (v) => validate?.(v) ?? null,
    }));
  },

  async confirm(question) {
    return (await vscode.window.showInformationMessage(question, { modal: true }, 'Yes', 'No')) === 'Yes';
  },

  async approve(step) {
    const button = approveButton(step);
    const choice = await vscode.window.showWarningMessage(step.title, { modal: true, detail: stepDetail(step) }, button);
    return choice === button;
  },

  async confirmTyped(question, word, step) {
    if (step) {
      const go = await vscode.window.showWarningMessage(step.title, { modal: true, detail: `${question}\n\n${stepDetail(step)}` }, 'Continue…');
      if (go !== 'Continue…') return false;
    }
    const typed = await vscode.window.showInputBox({
      title: `${TITLE} – this is hard to undo`,
      prompt: `${question} Type "${word}" to continue, or press Escape to stop.`,
      placeHolder: word,
      ignoreFocusOut: true,
      validateInput: (v) => (v && !word.startsWith(v) ? `Type exactly: ${word}` : null),
    });
    return typed === word;
  },
};
