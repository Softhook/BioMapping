/**
 * Unit tests for processed-CSV export, direct overwrite, source-folder memory
 * (`startIn`), and file-handle capture on open / drag-and-drop.
 *
 * Run: node --test tests/ui/test_export_csv_overwrite.js
 */

const assert = require('node:assert');
const test = require('node:test');
const { JSDOM } = require('jsdom');

const { AppState } = require('../../src/core/app_state.mjs');
const { Controllers } = require('../../src/core/controllers.mjs');
const { GSRFileSaver } = require('../../src/core/file_saver.mjs');
const { GSRFullscreen } = require('../../src/core/fullscreen.mjs');
const { GSRNotices } = require('../../src/core/notices.mjs');
const { FileExportEvents } = require('../../src/ui/events_file_export.mjs');
const { GSRTrackManager } = require('../../src/ui/tracks.mjs');
const { ExportUI } = require('../../src/ui/ui_export.mjs');

function makeFixture(trackName, extra = {}) {
  const track = {
    id: 'track-1',
    name: trackName,
    filterParams: { a: 1 },
    gpsFilterParams: { b: 2 },
    hasUnsavedLabels: true,
    sourceFileHandle: null,
    isMemoryOnly: false,
    ...extra,
  };
  const analyzer = {
    raw: [{ t: 0, gsr: 1 }],
    exportToCSV: () => 'Time,GSR\n0,1\n',
  };
  return { track, analyzer };
}

function makeExporter(track, analyzer) {
  return {
    ...ExportUI,
    _resolveTrackAndAnalyzer: () => ({ track, analyzer }),
  };
}

function makeFakeHandle(name) {
  let written = null;
  let closed = false;
  return {
    kind: 'file',
    name,
    get written() {
      return written;
    },
    get closed() {
      return closed;
    },
    createWritable: async () => ({
      write: async (blob) => {
        written = blob;
      },
      close: async () => {
        closed = true;
      },
    }),
  };
}

// ── ExportUI.exportCSV ────────────────────────────────────────────────────

test('exportCSV: appends _processed.csv and skips dialog for an unprocessed track', async () => {
  const { track, analyzer } = makeFixture('walk_01.csv');
  const exporter = makeExporter(track, analyzer);

  const origDialog = GSRNotices.dialog;
  const origSaveFile = GSRFileSaver.saveFile;
  let dialogCalled = false;
  let savedName = null;

  GSRNotices.dialog = async () => {
    dialogCalled = true;
    return 'ok';
  };
  GSRFileSaver.saveFile = async (_content, name) => {
    savedName = name;
    return true;
  };

  try {
    const result = await exporter.exportCSV(track.id);
    assert.strictEqual(result, true);
    assert.strictEqual(
      dialogCalled,
      false,
      'no overwrite dialog for raw track',
    );
    assert.strictEqual(savedName, 'walk_01_processed.csv');
    assert.strictEqual(track.hasUnsavedLabels, false);
  } finally {
    GSRNotices.dialog = origDialog;
    GSRFileSaver.saveFile = origSaveFile;
  }
});

test('exportCSV: warns with OK/Cancel and saves without duplicating _processed when no file handle', async () => {
  const dom = new JSDOM('<!doctype html><body></body>');
  global.document = dom.window.document;

  const { track, analyzer } = makeFixture('walk_01_processed.csv');
  const exporter = makeExporter(track, analyzer);

  const origSaveFile = GSRFileSaver.saveFile;
  let savedName = null;
  GSRFileSaver.saveFile = async (_content, name) => {
    savedName = name;
    return true;
  };

  try {
    const promise = exporter.exportCSV(track.id);

    const buttons = [...dom.window.document.querySelectorAll('button')];
    const okBtn = buttons.find((b) => b.textContent === 'OK');
    const cancelBtn = buttons.find((b) => b.textContent === 'Cancel');
    assert.ok(okBtn, 'OK button is shown');
    assert.ok(cancelBtn, 'Cancel button is shown');
    assert.ok(
      dom.window.document.body.textContent.includes('walk_01_processed.csv'),
      'dialog mentions the existing track filename',
    );

    okBtn.click();
    const result = await promise;
    assert.strictEqual(result, true);
    assert.strictEqual(
      savedName,
      'walk_01_processed.csv',
      'does not append _processed a second time',
    );
    assert.strictEqual(track.hasUnsavedLabels, false);
  } finally {
    GSRFileSaver.saveFile = origSaveFile;
    delete global.document;
    dom.window.close();
  }
});

test('exportCSV: aborts save and keeps unsaved-labels flag when user clicks Cancel', async () => {
  const dom = new JSDOM('<!doctype html><body></body>');
  global.document = dom.window.document;

  const { track, analyzer } = makeFixture('walk_01_processed.csv');
  const exporter = makeExporter(track, analyzer);

  const origSaveFile = GSRFileSaver.saveFile;
  let saveCalled = false;
  GSRFileSaver.saveFile = async () => {
    saveCalled = true;
    return true;
  };

  try {
    const promise = exporter.exportCSV(track.id);

    const cancelBtn = [...dom.window.document.querySelectorAll('button')].find(
      (b) => b.textContent === 'Cancel',
    );
    assert.ok(cancelBtn, 'Cancel button is shown');
    cancelBtn.click();

    const result = await promise;
    assert.strictEqual(result, false);
    assert.strictEqual(saveCalled, false, 'saveFile is not called on Cancel');
    assert.strictEqual(
      track.hasUnsavedLabels,
      true,
      'unsaved labels flag remains set when cancelled',
    );
  } finally {
    GSRFileSaver.saveFile = origSaveFile;
    delete global.document;
    dom.window.close();
  }
});

test('exportCSV: with sourceFileHandle, Overwrite writes in place without opening Save As', async () => {
  const dom = new JSDOM('<!doctype html><body></body>');
  global.document = dom.window.document;

  const fakeHandle = makeFakeHandle('walk_01_processed.csv');
  const { track, analyzer } = makeFixture('walk_01_processed.csv', {
    sourceFileHandle: fakeHandle,
  });
  const exporter = makeExporter(track, analyzer);

  const origSaveFile = GSRFileSaver.saveFile;
  const origOverwrite = GSRFileSaver.overwriteFile;
  let saveFileCalled = false;
  let overwriteArgs = null;

  GSRFileSaver.saveFile = async () => {
    saveFileCalled = true;
    return true;
  };
  GSRFileSaver.overwriteFile = async (content, handle, name) => {
    overwriteArgs = { content, handle, name };
    return true;
  };

  try {
    const promise = exporter.exportCSV(track.id);

    const buttons = [...dom.window.document.querySelectorAll('button')];
    const overwriteBtn = buttons.find((b) => b.textContent === 'Overwrite');
    const saveAsBtn = buttons.find((b) => b.textContent === 'Save As…');
    const cancelBtn = buttons.find((b) => b.textContent === 'Cancel');
    assert.ok(overwriteBtn, 'Overwrite button is shown');
    assert.ok(saveAsBtn, 'Save As… button is shown');
    assert.ok(cancelBtn, 'Cancel button is shown');

    overwriteBtn.click();
    const result = await promise;
    assert.strictEqual(result, true);
    assert.strictEqual(saveFileCalled, false, 'Save As dialog is skipped');
    assert.strictEqual(overwriteArgs.handle, fakeHandle);
    assert.strictEqual(overwriteArgs.name, 'walk_01_processed.csv');
    assert.strictEqual(track.hasUnsavedLabels, false);
  } finally {
    GSRFileSaver.saveFile = origSaveFile;
    GSRFileSaver.overwriteFile = origOverwrite;
    delete global.document;
    dom.window.close();
  }
});

test('exportCSV: with sourceFileHandle, Save As opens Save dialog in the same folder', async () => {
  const dom = new JSDOM('<!doctype html><body></body>');
  global.document = dom.window.document;

  const fakeHandle = makeFakeHandle('walk_01_processed.csv');
  const { track, analyzer } = makeFixture('walk_01_processed.csv', {
    sourceFileHandle: fakeHandle,
  });
  const exporter = makeExporter(track, analyzer);

  const origSaveFile = GSRFileSaver.saveFile;
  let capturedName = null;
  let capturedOptions = null;

  GSRFileSaver.saveFile = async (_content, name, _types, options) => {
    capturedName = name;
    capturedOptions = options;
    return true;
  };

  try {
    const promise = exporter.exportCSV(track.id);

    const saveAsBtn = [...dom.window.document.querySelectorAll('button')].find(
      (b) => b.textContent === 'Save As…',
    );
    assert.ok(saveAsBtn, 'Save As… button is shown');
    saveAsBtn.click();

    const result = await promise;
    assert.strictEqual(result, true);
    assert.strictEqual(capturedName, 'walk_01_processed.csv');
    assert.deepStrictEqual(capturedOptions, { startIn: fakeHandle });
  } finally {
    GSRFileSaver.saveFile = origSaveFile;
    delete global.document;
    dom.window.close();
  }
});

test('exportCSV: skips overwrite warning for memory-only tracks (e.g. demo) while keeping single _processed', async () => {
  const { track, analyzer } = makeFixture('default_processed.csv', {
    isMemoryOnly: true,
  });
  const exporter = makeExporter(track, analyzer);

  const origDialog = GSRNotices.dialog;
  const origSaveFile = GSRFileSaver.saveFile;
  let dialogCalled = false;
  let savedName = null;

  GSRNotices.dialog = async () => {
    dialogCalled = true;
    return 'ok';
  };
  GSRFileSaver.saveFile = async (_content, name) => {
    savedName = name;
    return true;
  };

  try {
    const result = await exporter.exportCSV(track.id);
    assert.strictEqual(result, true);
    assert.strictEqual(
      dialogCalled,
      false,
      'no overwrite warning for built-in demo / zip track',
    );
    assert.strictEqual(savedName, 'default_processed.csv');
  } finally {
    GSRNotices.dialog = origDialog;
    GSRFileSaver.saveFile = origSaveFile;
  }
});

test('exportCSV: handles case-insensitive _PROCESSED suffix without doubling', async () => {
  const { track, analyzer } = makeFixture('Walk_02_PROCESSED.csv');
  const exporter = makeExporter(track, analyzer);

  const origDialog = GSRNotices.dialog;
  const origSaveFile = GSRFileSaver.saveFile;
  const origActiveTrack = AppState.activeTrack;
  let dialogCalled = false;
  let savedName = null;

  GSRNotices.dialog = async () => {
    dialogCalled = true;
    return 'ok';
  };
  GSRFileSaver.saveFile = async (_content, name) => {
    savedName = name;
    return true;
  };

  try {
    const result = await exporter.exportCSV(track.id);
    assert.strictEqual(result, true);
    assert.strictEqual(dialogCalled, true);
    assert.strictEqual(savedName, 'Walk_02_PROCESSED.csv');
  } finally {
    GSRNotices.dialog = origDialog;
    GSRFileSaver.saveFile = origSaveFile;
    AppState.activeTrack = origActiveTrack;
  }
});

// ── GSRFileSaver.overwriteFile & startIn retry ────────────────────────────

test('GSRFileSaver.overwriteFile: writes directly to handle when writable', async () => {
  const fakeHandle = makeFakeHandle('walk_01_processed.csv');
  const result = await GSRFileSaver.overwriteFile(
    'Time,GSR\n0,1\n',
    fakeHandle,
    'walk_01_processed.csv',
  );
  assert.strictEqual(result, true);
  assert.ok(fakeHandle.written instanceof Blob);
  assert.strictEqual(fakeHandle.closed, true);
});

test('GSRFileSaver.overwriteFile: returns false on NotAllowedError without falling back', async () => {
  const origSaveFile = GSRFileSaver.saveFile;
  let fallbackCalled = false;
  GSRFileSaver.saveFile = async () => {
    fallbackCalled = true;
    return true;
  };
  const deniedHandle = {
    kind: 'file',
    name: 'walk_01_processed.csv',
    createWritable: async () => {
      const err = new Error('Permission denied');
      err.name = 'NotAllowedError';
      throw err;
    },
  };

  try {
    const result = await GSRFileSaver.overwriteFile(
      'Time,GSR\n0,1\n',
      deniedHandle,
      'walk_01_processed.csv',
    );
    assert.strictEqual(result, false);
    assert.strictEqual(fallbackCalled, false);
  } finally {
    GSRFileSaver.saveFile = origSaveFile;
  }
});

test('GSRFileSaver.overwriteFile: falls back to saveFile on NotFoundError', async () => {
  const origSaveFile = GSRFileSaver.saveFile;
  let fallbackArgs = null;
  GSRFileSaver.saveFile = async (_content, name, _types, options) => {
    fallbackArgs = { name, options };
    return true;
  };
  const staleHandle = {
    kind: 'file',
    name: 'walk_01_processed.csv',
    createWritable: async () => {
      const err = new Error('File moved');
      err.name = 'NotFoundError';
      throw err;
    },
  };

  try {
    const result = await GSRFileSaver.overwriteFile(
      'Time,GSR\n0,1\n',
      staleHandle,
      'walk_01_processed.csv',
    );
    assert.strictEqual(result, true);
    assert.strictEqual(fallbackArgs.name, 'walk_01_processed.csv');
    assert.strictEqual(
      fallbackArgs.options,
      undefined,
      'omits stale dead handle from startIn on NotFoundError',
    );
  } finally {
    GSRFileSaver.saveFile = origSaveFile;
  }
});

test('GSRFileSaver.overwriteFile: aborts writable on write failure and returns false on SecurityError', async () => {
  const origSaveFile = GSRFileSaver.saveFile;
  let fallbackCalled = false;
  GSRFileSaver.saveFile = async () => {
    fallbackCalled = true;
    return true;
  };

  let aborted = false;
  const secHandle = {
    kind: 'file',
    name: 'walk_01_processed.csv',
    createWritable: async () => ({
      write: async () => {
        const err = new Error('User activation required');
        err.name = 'SecurityError';
        throw err;
      },
      abort: async () => {
        aborted = true;
      },
      close: async () => {},
    }),
  };

  try {
    const result = await GSRFileSaver.overwriteFile(
      'Time,GSR\n0,1\n',
      secHandle,
      'walk_01_processed.csv',
    );
    assert.strictEqual(result, false);
    assert.strictEqual(aborted, true, 'writable.abort() called on error');
    assert.strictEqual(
      fallbackCalled,
      false,
      'does not silently download on SecurityError',
    );
  } finally {
    GSRFileSaver.saveFile = origSaveFile;
  }
});

test('exportCSV: does not allow in-place overwrite when track was renamed away from sourceFileHandle', async () => {
  const dom = new JSDOM('<!doctype html><body></body>');
  global.document = dom.window.document;

  // Raw file renamed to end with _processed must NOT overwrite the raw file on disk
  const rawHandle = makeFakeHandle('raw_walk.csv');
  const { track, analyzer } = makeFixture('raw_walk_processed', {
    sourceFileHandle: rawHandle,
  });
  const exporter = makeExporter(track, analyzer);

  const origSaveFile = GSRFileSaver.saveFile;
  const origOverwrite = GSRFileSaver.overwriteFile;
  let overwriteCalled = false;
  let savedName = null;

  GSRFileSaver.overwriteFile = async () => {
    overwriteCalled = true;
    return true;
  };
  GSRFileSaver.saveFile = async (_content, name) => {
    savedName = name;
    return true;
  };

  try {
    const promise = exporter.exportCSV(track.id);
    const buttons = [...dom.window.document.querySelectorAll('button')];
    assert.strictEqual(
      buttons.find((b) => b.textContent === 'Overwrite'),
      undefined,
      'Overwrite button must not be offered when handle does not match target',
    );
    const okBtn = buttons.find((b) => b.textContent === 'OK');
    assert.ok(okBtn, 'falls back to OK/Cancel save dialog');
    okBtn.click();

    const result = await promise;
    assert.strictEqual(result, true);
    assert.strictEqual(overwriteCalled, false);
    assert.strictEqual(savedName, 'raw_walk_processed.csv');
  } finally {
    GSRFileSaver.saveFile = origSaveFile;
    GSRFileSaver.overwriteFile = origOverwrite;
    delete global.document;
    dom.window.close();
  }
});

test('GSRFileSaver.saveFile: retries without startIn on TypeError, but not on SecurityError', async () => {
  const origWindow = global.window;
  const fakeHandle = { kind: 'file', name: 'walk_01_processed.csv' };

  // 1. TypeError → retries once without startIn
  const typeErrCalls = [];
  global.window = {
    showSaveFilePicker: async (opts) => {
      typeErrCalls.push({ ...opts });
      if (opts.startIn) {
        throw new TypeError('Invalid startIn handle');
      }
      return makeFakeHandle('walk_01_processed.csv');
    },
  };

  try {
    const result = await GSRFileSaver.saveFile(
      'Time,GSR\n0,1\n',
      'walk_01_processed.csv',
      undefined,
      { startIn: fakeHandle },
    );
    assert.strictEqual(result, true);
    assert.strictEqual(typeErrCalls.length, 2, 'retried once without startIn');
    assert.strictEqual(typeErrCalls[0].startIn, fakeHandle);
    assert.strictEqual(typeErrCalls[1].startIn, undefined);

    // 2. SecurityError → does NOT call showSaveFilePicker a second time
    const secErrCalls = [];
    global.window = {
      showSaveFilePicker: async (opts) => {
        secErrCalls.push({ ...opts });
        const err = new Error('Blocked');
        err.name = 'SecurityError';
        throw err;
      },
    };
    const fallbackResult = await GSRFileSaver.saveFile(
      'Time,GSR\n0,1\n',
      'walk_01_processed.csv',
      undefined,
      { startIn: fakeHandle },
    );
    assert.strictEqual(fallbackResult, true);
    assert.strictEqual(
      secErrCalls.length,
      1,
      'does not retry picker on SecurityError',
    );
  } finally {
    if (origWindow === undefined) delete global.window;
    else global.window = origWindow;
  }
});

// ── TrackLoading.openFilesWithPicker ──────────────────────────────────────

test('openFilesWithPicker: captures file handles and passes them to handleIncomingFiles', async () => {
  const origWindow = global.window;
  const origTM = Controllers.trackManager;
  const origRestorePill = GSRFullscreen.showRestorePill;

  const fakeFile = { name: 'walk_01_processed.csv' };
  const fakeHandle = {
    kind: 'file',
    name: 'walk_01_processed.csv',
    getFile: async () => fakeFile,
  };

  let receivedFiles = null;
  let receivedHandles = null;
  let restorePillCalled = false;

  Controllers.trackManager = {
    _browserFsSave: true,
    handleIncomingFiles: (files, handles) => {
      receivedFiles = files;
      receivedHandles = handles;
    },
  };
  GSRFullscreen.showRestorePill = () => {
    restorePillCalled = true;
  };
  global.window = {
    showOpenFilePicker: async () => [fakeHandle],
  };

  try {
    await GSRTrackManager.openFilesWithPicker();
    assert.deepStrictEqual(receivedFiles, [fakeFile]);
    assert.strictEqual(receivedHandles.get(fakeFile), fakeHandle);
    assert.strictEqual(restorePillCalled, true);
  } finally {
    if (origWindow === undefined) delete global.window;
    else global.window = origWindow;
    Controllers.trackManager = origTM;
    GSRFullscreen.showRestorePill = origRestorePill;
  }
});

test('openFilesWithPicker: restores fullscreen pill even when user cancels (AbortError)', async () => {
  const origWindow = global.window;
  const origTM = Controllers.trackManager;
  const origRestorePill = GSRFullscreen.showRestorePill;
  let restorePillCalled = false;

  Controllers.trackManager = {
    _browserFsSave: true,
    handleIncomingFiles: () => {},
  };
  GSRFullscreen.showRestorePill = () => {
    restorePillCalled = true;
  };
  global.window = {
    showOpenFilePicker: async () => {
      const err = new Error('Cancelled');
      err.name = 'AbortError';
      throw err;
    },
  };

  try {
    await GSRTrackManager.openFilesWithPicker();
    assert.strictEqual(restorePillCalled, true);
  } finally {
    if (origWindow === undefined) delete global.window;
    else global.window = origWindow;
    Controllers.trackManager = origTM;
    GSRFullscreen.showRestorePill = origRestorePill;
  }
});

test('openFilesWithPicker: reports per-handle getFile failure without reopening fileInput', async () => {
  const origWindow = global.window;
  const origTM = Controllers.trackManager;
  const origFileInput = AppState.fileInput;
  const origReport = GSRNotices.report;

  const goodFile = { name: 'good_processed.csv' };
  const goodHandle = {
    kind: 'file',
    name: 'good_processed.csv',
    getFile: async () => goodFile,
  };
  const badHandle = {
    kind: 'file',
    name: 'bad.csv',
    getFile: async () => {
      throw new Error('Permission revoked');
    },
  };

  let fileInputClicked = false;
  let receivedFiles = null;
  let reportedMsg = null;

  AppState.fileInput = {
    click: () => {
      fileInputClicked = true;
    },
  };
  GSRNotices.report = (msg) => {
    reportedMsg = msg;
  };
  Controllers.trackManager = {
    _browserFsSave: false,
    handleIncomingFiles: (files) => {
      receivedFiles = files;
    },
  };
  global.window = {
    showOpenFilePicker: async () => [badHandle, goodHandle],
  };

  try {
    await GSRTrackManager.openFilesWithPicker();
    assert.strictEqual(
      fileInputClicked,
      false,
      'must not reopen fallback fileInput when picker succeeded',
    );
    assert.deepStrictEqual(receivedFiles, [goodFile]);
    assert.ok(reportedMsg?.includes('bad.csv'));
  } finally {
    if (origWindow === undefined) delete global.window;
    else global.window = origWindow;
    Controllers.trackManager = origTM;
    AppState.fileInput = origFileInput;
    GSRNotices.report = origReport;
  }
});

// ── Drag-and-drop handle capture & per-file fallback ──────────────────────

test('drop handler: preserves handles and falls back per-file if one handle fails', async () => {
  const dom = new JSDOM(`<!doctype html><body>
    <div id="dropZone"><input type="file" id="fileInput" /></div>
    <button id="exportCsvBtn"></button>
    <button id="exportImageBtn"></button>
    <button id="exportMapBtn"></button>
    <button id="exportSvgBtn"></button>
    <button id="exportCzmlBtn"></button>
    <button id="exportKmlBtn"></button>
    <button id="exportProjectBtn"></button>
    <button id="loadDemoBtn"></button>
  </body>`);
  const origDoc = global.document;
  const origDropZone = AppState.dropZone;
  const origFileInput = AppState.fileInput;
  const origHandleIncoming = GSRTrackManager.handleIncomingFiles;

  global.document = dom.window.document;
  AppState.dropZone = dom.window.document.getElementById('dropZone');
  AppState.fileInput = dom.window.document.getElementById('fileInput');

  let receivedFiles = null;
  let receivedHandles = null;
  let resolveIncoming;
  const incomingDone = new Promise((r) => {
    resolveIncoming = r;
  });

  GSRTrackManager.handleIncomingFiles = (files, handles) => {
    receivedFiles = files;
    receivedHandles = handles;
    resolveIncoming();
  };

  try {
    FileExportEvents._bindFileAndExportControls();

    const fileAFromHandle = { name: 'a_processed.csv' };
    const handleA = {
      kind: 'file',
      name: 'a_processed.csv',
      getFile: async () => fileAFromHandle,
    };
    const fileBFallback = { name: 'b_processed.csv' };

    const dropEvent = new dom.window.Event('drop', {
      bubbles: true,
      cancelable: true,
    });
    Object.defineProperty(dropEvent, 'dataTransfer', {
      value: {
        items: [
          {
            kind: 'file',
            getAsFile: () => ({ name: 'a_fallback.csv' }),
            getAsFileSystemHandle: async () => handleA,
          },
          {
            kind: 'file',
            getAsFile: () => fileBFallback,
            getAsFileSystemHandle: async () => {
              throw new Error('handle unavailable');
            },
          },
        ],
        files: [fileAFromHandle, fileBFallback],
        types: ['Files'],
      },
    });

    AppState.dropZone.dispatchEvent(dropEvent);
    await incomingDone;

    assert.deepStrictEqual(
      receivedFiles,
      [fileAFromHandle, fileBFallback],
      'both files are loaded even when one handle fails',
    );
    assert.strictEqual(receivedHandles.get(fileAFromHandle), handleA);
    assert.strictEqual(receivedHandles.has(fileBFallback), false);
  } finally {
    GSRTrackManager.handleIncomingFiles = origHandleIncoming;
    AppState.dropZone = origDropZone;
    AppState.fileInput = origFileInput;
    global.document = origDoc;
    dom.window.close();
  }
});
