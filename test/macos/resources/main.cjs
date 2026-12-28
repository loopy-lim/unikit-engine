const {app, BrowserWindow} = require('electron');
const path = require('node:path');
let window;
app.whenReady().then(async () => {
  window = new BrowserWindow({width: 800, height: 600, useContentSize: true});
  window.webContents.on('console-message', event => console.log(event.message));
  window.webContents.on('render-process-gone', () => app.exit(1));
  await window.loadFile(path.join(__dirname, 'index.html'));
  if (app.getGPUFeatureStatus().gpu_compositing !== 'enabled') app.exit(1);
});
app.on('window-all-closed', () => app.quit());
