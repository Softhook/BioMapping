/**
 * Unit tests for self-opening shareable HTML export & receiver:
 *   - src/spatial/share_html.mjs (buildShareableHtml)
 *   - src/spatial/collective_project.mjs (exportShareableHtml, _shareMetadata)
 *   - src/ui/share_receiver.mjs (GSRShareReceiver handshake, title card & 3D tour launch)
 *   - src/core/file_saver.mjs (.html format info)
 */

const assert = require('node:assert');
const test = require('node:test');
const JSZip = require('jszip');
const { JSDOM } = require('jsdom');

const {
  buildShareableHtml,
  SHARE_MSG_ACK,
  SHARE_MSG_LOAD,
  SHARE_MSG_PING,
  SHARE_MSG_READY,
  SHARE_VISUALISER_URL,
} = require('../src/spatial/share_html.mjs');
const { GSRFileSaver } = require('../src/core/file_saver.mjs');
const { AppState } = require('../src/core/app_state.mjs');
const { Controllers } = require('../src/core/controllers.mjs');
const { GSRGlobe3DView } = require('../src/map/globe3d_view.mjs');
const {
  GSRCollectiveProject,
} = require('../src/spatial/collective_project.mjs');
const { GSRShareReceiver } = require('../src/ui/share_receiver.mjs');

test('GSRFileSaver.getFormatInfo recognizes .html files', () => {
  assert.deepStrictEqual(GSRFileSaver.getFormatInfo('walk_biomapping.html'), {
    mimeType: 'text/html',
    description: 'HTML File (*.html)',
    ext: '.html',
  });
});

test('buildShareableHtml embeds iframe, metadata, base64 payload, and escapes HTML safely', () => {
  const html = buildShareableHtml({
    zipBase64: 'UEsDBAoAAAAAA',
    filename: 'Stokey.zip',
    title: 'Stokey <Walk> & "Notes"',
    subtitle: '2 photos · 1 voice note',
    trackCount: 1,
    hasMedia: true,
    hasAudio: true,
  });

  assert.ok(html.startsWith('<!doctype html>'));
  assert.ok(
    html.includes(
      `src="${SHARE_VISUALISER_URL}?share=1" allow="autoplay; fullscreen"`,
    ),
    'iframe should point to visualiser with ?share=1 and autoplay/fullscreen permission',
  );
  assert.ok(
    html.includes('Stokey &lt;Walk&gt; &amp; &quot;Notes&quot;'),
    'HTML title should be escaped',
  );
  assert.ok(
    !html.includes('Stokey <Walk>'),
    'raw unescaped angle brackets must not appear in HTML',
  );
  assert.ok(
    html.includes(
      '<script id="biomap-zip-data" type="text/plain">UEsDBAoAAAAAA</script>',
    ),
    'base64 zip payload should be embedded verbatim',
  );
  assert.ok(
    html.includes('downloadZipBtn'),
    'offline fallback .zip download button should be present',
  );
});

test('the share wrapper hands the walk only to the visualiser site', () => {
  const html = buildShareableHtml({
    zipBase64: Buffer.from('zip bytes').toString('base64'),
    filename: 'Stokey.zip',
    title: 'Stokey',
  });
  const dom = new JSDOM(html, { runScripts: 'dangerously' });
  const win = dom.window;
  const frameWin = win.document.getElementById('app').contentWindow;
  const sent = [];
  frameWin.postMessage = (msg, targetOrigin) => {
    sent.push({ type: msg.type, targetOrigin });
  };
  const ready = (origin) =>
    win.dispatchEvent(
      new win.MessageEvent('message', {
        data: { type: SHARE_MSG_READY },
        origin,
        source: frameWin,
      }),
    );

  try {
    // A message from any other site is ignored.
    ready('https://example.com');
    assert.deepStrictEqual(sent, []);

    // The visualiser asking for the walk gets it, addressed to its site only.
    ready(new URL(SHARE_VISUALISER_URL).origin);
    assert.deepStrictEqual(sent, [
      {
        type: SHARE_MSG_LOAD,
        targetOrigin: new URL(SHARE_VISUALISER_URL).origin,
      },
    ]);
  } finally {
    win.close();
  }
});

test('GSRCollectiveProject.exportShareableHtml packages a real round-trippable zip inside HTML', async () => {
  const prevJSZip = global.JSZip;
  const prevDoc = global.document;
  const prevSaveFile = GSRFileSaver.saveFile;
  const prevCollectiveManager = AppState.collectiveManager;

  let savedContent = null;
  let savedName = null;

  global.JSZip = JSZip;
  global.document = { getElementById: () => null };
  GSRFileSaver.saveFile = async (content, name) => {
    savedContent = content;
    savedName = name;
    return true;
  };
  AppState.collectiveManager = {
    tracks: [
      {
        id: 't1',
        name: 'Stokey_Walk.csv',
        color: '#ff0000',
        enabled: true,
        hasUnsavedLabels: true,
        filterParams: {},
        gpsFilterParams: {},
        mediaItems: [
          { type: 'photo', id: 'p1' },
          { type: 'audio', id: 'a1' },
        ],
        analyzer: {
          filtered: [1, 2, 3],
          exportToCSV: () => 'timestamp,gsr,lat,lon\n0,1.2,51.5,-0.1\n',
        },
      },
    ],
  };

  try {
    await GSRCollectiveProject.exportShareableHtml();

    assert.strictEqual(savedName, 'Stokey_Walk_biomapping.html');
    assert.strictEqual(typeof savedContent, 'string');

    // Extract embedded base64 zip and verify it is a valid BioMapping project zip.
    const match = savedContent.match(
      /<script id="biomap-zip-data" type="text\/plain">([^<]+)<\/script>/,
    );
    assert.ok(match, 'embedded base64 zip script tag should exist');

    const zipBytes = Buffer.from(match[1], 'base64');
    const zip = await JSZip.loadAsync(zipBytes);
    const manifestEntry = zip.file('manifest.json');
    assert.ok(manifestEntry, 'embedded zip should contain manifest.json');
    const manifest = JSON.parse(await manifestEntry.async('string'));
    assert.strictEqual(manifest.tracks.length, 1);
    assert.strictEqual(manifest.tracks[0].name, 'Stokey_Walk.csv');

    // The title card counts photos and voice notes by each item's `type`.
    const metaMatch = savedContent.match(
      /<script id="biomap-meta" type="application\/json">([^<]+)<\/script>/,
    );
    assert.ok(metaMatch, 'embedded meta script tag should exist');
    const meta = JSON.parse(metaMatch[1]);
    assert.strictEqual(meta.subtitle, '1 photo · 1 voice note');
    assert.strictEqual(meta.hasAudio, true);

    // A share file can't be loaded back in, so labels stay marked unsaved.
    assert.strictEqual(
      AppState.collectiveManager.tracks[0].hasUnsavedLabels,
      true,
    );
  } finally {
    global.JSZip = prevJSZip;
    global.document = prevDoc;
    GSRFileSaver.saveFile = prevSaveFile;
    AppState.collectiveManager = prevCollectiveManager;
  }
});

test('GSRShareReceiver shows title card, imports project, pre-warms 3D globe, and starts replay tour on Play click', async () => {
  const dom = new JSDOM(
    `<!doctype html><html><body>
      <div id="shareSplashOverlay" hidden>
        <h2 id="shareSplashTitle">Bio Mapping Walk</h2>
        <p id="shareSplashSubtitle" hidden></p>
        <p id="shareSplashError" hidden></p>
        <button id="shareSplashPlayBtn" type="button" disabled></button>
        <button id="shareSplashExploreBtn" type="button" hidden></button>
        <p id="shareSplashHint" hidden></p>
      </div>
    </body></html>`,
    { url: 'https://softhook.github.io/BioMapping/visualiser/?share=1' },
  );

  const prevWindow = global.window;
  const prevDocument = global.document;
  const prevBlob = global.Blob;
  const prevImport = Controllers.collectiveProject?.importProject;
  const prevEvents = Controllers.events;
  const prevWhenReady = GSRGlobe3DView.whenReady;
  const prevStartReplay = GSRGlobe3DView.startReplayTour;
  const prevViewMode = AppState.viewMode;
  const prevSurfaceView = AppState.surfaceView;

  const posted = [];
  const parentStub = {
    postMessage(msg) {
      posted.push(msg);
    },
  };
  Object.defineProperty(dom.window, 'parent', {
    value: parentStub,
    configurable: true,
  });

  global.window = dom.window;
  global.document = dom.window.document;
  global.Blob = dom.window.Blob;

  let importedSkipConfirm = false;
  let surfaceSetTo = null;
  let tourStarted = false;

  Controllers.collectiveProject = {
    async importProject(_blob, opts) {
      importedSkipConfirm = Boolean(opts?.skipConfirm);
      AppState.viewMode = 'single';
      return true;
    },
  };
  Controllers.events = {
    setSurface(target) {
      surfaceSetTo = target;
      AppState.surfaceView = target;
    },
  };
  GSRGlobe3DView.whenReady = async () => true;
  GSRGlobe3DView.startReplayTour = () => {
    tourStarted = true;
    return true;
  };

  // Reset receiver state for test isolation.
  GSRShareReceiver._initialized = false;
  GSRShareReceiver._handledLoad = false;

  try {
    assert.strictEqual(GSRShareReceiver.isShareMode(), true);
    GSRShareReceiver.init();

    const overlay = dom.window.document.getElementById('shareSplashOverlay');
    assert.strictEqual(
      overlay.hidden,
      false,
      'title card should be visible in share mode',
    );
    assert.deepStrictEqual(posted[0], { type: SHARE_MSG_READY });

    // Parent ping should re-emit READY before payload arrives.
    GSRShareReceiver._onMessage({ data: { type: SHARE_MSG_PING } });
    assert.deepStrictEqual(posted[1], { type: SHARE_MSG_READY });

    // Deliver the shared project payload.
    const fakeZip = new Uint8Array([80, 75, 5, 6]).buffer;
    await GSRShareReceiver.loadSharedPayload({
      zipBuffer: fakeZip,
      title: 'Stokey Walk',
      subtitle: '1 voice note',
      hasAudio: true,
      autoTour: 'replay',
    });

    assert.strictEqual(
      importedSkipConfirm,
      true,
      'should skip replace confirmation dialog',
    );
    assert.strictEqual(
      surfaceSetTo,
      'globe',
      'should pre-warm 3D globe behind title card',
    );
    assert.strictEqual(
      dom.window.document.getElementById('shareSplashTitle').textContent,
      'Stokey Walk',
    );
    const playBtn = dom.window.document.getElementById('shareSplashPlayBtn');
    assert.strictEqual(
      playBtn.disabled,
      false,
      'Play button should be enabled once ready',
    );
    assert.ok(playBtn.textContent.includes('Play 3D Walk'));
    assert.ok(
      dom.window.document
        .getElementById('shareSplashHint')
        .textContent.includes('sound on'),
    );

    // Clicking Play should dismiss overlay and launch the 3D Replay Tour.
    await GSRShareReceiver._handlePlayClick();
    assert.strictEqual(
      tourStarted,
      true,
      'Play click should start 3D Replay Tour',
    );
    assert.ok(overlay.classList.contains('is-hiding'));

    // Also verify ACK is posted when load arrives via postMessage.
    GSRShareReceiver._handledLoad = false;
    GSRShareReceiver._onMessage({
      data: {
        type: SHARE_MSG_LOAD,
        payload: { zipBuffer: fakeZip, title: 'Ack Test' },
      },
    });
    assert.ok(
      posted.some((m) => m.type === SHARE_MSG_ACK),
      'receiver should post ACK back to wrapper',
    );
    // Let the async loadSharedPayload triggered by _onMessage settle before
    // tearing down the jsdom globals in finally.
    await new Promise((r) => setTimeout(r, 10));
  } finally {
    GSRShareReceiver._initialized = false;
    GSRShareReceiver._handledLoad = false;
    global.window = prevWindow;
    global.document = prevDocument;
    global.Blob = prevBlob;
    if (prevImport) Controllers.collectiveProject.importProject = prevImport;
    Controllers.events = prevEvents;
    GSRGlobe3DView.whenReady = prevWhenReady;
    GSRGlobe3DView.startReplayTour = prevStartReplay;
    AppState.viewMode = prevViewMode;
    AppState.surfaceView = prevSurfaceView;
  }
});
