// Entry point of the Tuggo desktop app.

import { app } from 'electron';
import { startApp } from './main.ts';

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  const folderArg = process.argv.slice(app.isPackaged ? 1 : 2).find((a) => !a.startsWith('-'));
  const started = startApp(folderArg ? { folder: folderArg } : {});
  app.on('second-instance', () => {
    void started.then(({ window }) => {
      if (window.isDestroyed()) return;
      if (window.isMinimized()) window.restore();
      window.focus();
    });
  });
  app.on('window-all-closed', () => app.quit());
  started.catch((error: unknown) => {
    console.error(error);
    app.exit(1);
  });
}
