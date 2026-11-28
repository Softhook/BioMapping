/**
 * dependency-cruiser config: no import cycles, and the analysis layers stay
 * free of UI imports. Run via `npm run lint:deps`.
 */
module.exports = {
  forbidden: [
    {
      name: 'no-circular',
      severity: 'error',
      comment:
        'Circular imports make a module impossible to understand in isolation. ' +
        'If you hit this, either invert the dependency (callback/registration ' +
        'instead of a mutual import) or route the shared reference through ' +
        'core/controllers.mjs the way ui.mjs/events.mjs/tracks.mjs/ ' +
        'collective_project.mjs do.',
      from: {},
      to: { circular: true },
    },
    {
      name: 'no-ui-imports-in-signal-gps-osm',
      severity: 'error',
      comment:
        'signal/, gps/, and osm/ are the DOM-free analysis layers — keeping ' +
        'them free of ui/map/render/live imports is what lets them run ' +
        'standalone in tests.',
      from: { path: '^src/(signal|gps|osm)/' },
      to: { path: '^src/(ui|map|render|live)/' },
    },
    {
      name: 'no-main-app-ui-in-live',
      severity: 'error',
      comment:
        'live/ powers standalone live.html as a lightweight mobile receiver — ' +
        'keep it free of main-app UI, 3D globe, canvas renderers, OSM, and AppState/LayoutManager.',
      from: { path: '^src/live/' },
      to: {
        path: '^src/(ui|render|spatial|osm|map/globe3d|core/layout_manager|core/app_state)',
      },
    },
  ],
  options: {
    doNotFollow: { path: 'node_modules' },
    tsPreCompilationDeps: false,
    includeOnly: '^src',
    enhancedResolveOptions: {
      exportsFields: ['exports'],
      conditionNames: ['import', 'require', 'node', 'default'],
    },
  },
};
