/**
 * BioMapping 2.0 — 3D OSM buildings
 * Copyright (c) 2026 Christian Nold
 * Licensed under the Bio Mapping Community Licence 1.0.
 *
 * Extrudes raw OpenStreetMap Overpass building footprints into one batched GPU
 * primitive (token-free — no Cesium ion account). Pure geometry:
 * buildPrimitive() returns a Cesium.Primitive (or null); GSRGlobeManager owns
 * the fetch orchestration, the ion-tiles fallback, and the scene lifecycle.
 */

import { GeoUtils } from '../../gps/geo_utils.mjs';

const WALL_RESIDENTIAL_TYPES = new Set([
  'residential',
  'house',
  'terrace',
  'apartments',
  'detached',
  'semi',
]);
const ROOF_RESIDENTIAL_TYPES = new Set([...WALL_RESIDENTIAL_TYPES, 'cottage']);
const WALL_COMMERCIAL_TYPES = new Set([
  'commercial',
  'office',
  'retail',
  'civic',
  'public',
]);
const ROOF_COMMERCIAL_TYPES = new Set([
  ...WALL_COMMERCIAL_TYPES,
  'school',
  'university',
  'hotel',
]);
const INDUSTRIAL_TYPES = new Set(['industrial', 'warehouse', 'garage', 'shed']);

function tryCssColor(css) {
  if (!css) return null;
  try {
    return Cesium.Color.fromCssColorString(css) || null;
  } catch (_e) {
    return null;
  }
}

function pushPolygonInstance(list, id, makeGeometry, color) {
  try {
    list.push(
      new Cesium.GeometryInstance({
        geometry: makeGeometry(),
        attributes: {
          color: Cesium.ColorGeometryInstanceAttribute.fromColor(color),
        },
        id,
      }),
    );
  } catch (_err) {
    // Skip an invalid / degenerate polygon cleanly.
  }
}

/**
 * A footprint as the flat [lon, lat, lon, lat, …] list Cesium wants, without
 * the closing vertex OSM repeats at the end of a closed way.
 */
function footprintDegrees(coords) {
  let n = coords.length;
  if (n > 3 && GeoUtils.isClosedRing(coords)) {
    n--;
  }
  const out = [];
  for (let i = 0; i < n; i++) out.push(coords[i].lon, coords[i].lat);
  return out;
}

export const GSRGlobe3DBuildings = {
  /** Per-style default fill colour for extruded OSM footprints. */
  fillColor(style) {
    switch (style) {
      case 'dark':
        return Cesium.Color.fromCssColorString('#242833');
      case 'monochrome':
        return Cesium.Color.fromCssColorString('#e4e7ee');
      case 'glass':
        return Cesium.Color.fromCssColorString('#00d4ff').withAlpha(0.35);
      default:
        return Cesium.Color.fromCssColorString('#ded7cb'); // realistic wall base
    }
  },

  /** Facade wall colour for realistic style based on building metadata. */
  wallColorFor(tags) {
    const tagColor = tryCssColor(
      tags && (tags['building:colour'] || tags['building:color']),
    );
    if (tagColor) return tagColor;
    const bType = tags?.building;
    if (WALL_COMMERCIAL_TYPES.has(bType)) {
      return Cesium.Color.fromCssColorString('#d6dbe0'); // cool modern limestone/concrete
    }
    if (WALL_RESIDENTIAL_TYPES.has(bType)) {
      return Cesium.Color.fromCssColorString('#dfd6c8'); // warm stucco/stone
    }
    if (INDUSTRIAL_TYPES.has(bType)) {
      return Cesium.Color.fromCssColorString('#d0c9bd'); // muted industrial tone
    }
    return Cesium.Color.fromCssColorString('#ded7cb'); // default warm architectural limestone
  },

  /** Roof cap colour for realistic style based on building metadata. */
  roofColorFor(tags) {
    const tagColor = tryCssColor(
      tags && (tags['roof:colour'] || tags['roof:color']),
    );
    if (tagColor) return tagColor;
    const bType = tags?.building;
    // Residential / living -> warm terracotta clay cap
    if (ROOF_RESIDENTIAL_TYPES.has(bType)) {
      return Cesium.Color.fromCssColorString('#a35242');
    }
    // Commercial / civic / institutional -> dark zinc / slate charcoal cap
    if (ROOF_COMMERCIAL_TYPES.has(bType)) {
      return Cesium.Color.fromCssColorString('#373d47');
    }
    // Utility / industrial / shed / garage -> weathered dark graphite / bronze
    if (INDUSTRIAL_TYPES.has(bType)) {
      return Cesium.Color.fromCssColorString('#48443e');
    }
    // Default building cap -> dark architectural matte cap
    return Cesium.Color.fromCssColorString('#46423d');
  },

  /** Roof edge outline colour for realistic architectural silhouette definition. */
  outlineColorFor() {
    return Cesium.Color.fromCssColorString('#262320').withAlpha(0.75);
  },

  /** Cesium3DTileStyle colour expression for the ion-tiles fallback path. */
  tileStyleExpression(style) {
    switch (style) {
      case 'dark':
        return "color('#1c202a', 1.0)";
      case 'monochrome':
        return "color('#f0f2f6', 1.0)";
      case 'glass':
        return "color('rgba(52, 100, 138, 0.45)')";
      default:
        // Cesium3DTileStyle expression syntax — ${building}/${height} are evaluated
        // by Cesium's style engine against tile feature properties, not JS interpolation.
        // biome-ignore lint/suspicious/noTemplateCurlyInString: see comment above
        return "Boolean(${building} === 'residential' || ${building} === 'house' || ${building} === 'apartments') ? color('#b56958') : Boolean(${building} === 'commercial' || ${building} === 'office' || ${building} === 'retail') ? color('#8d9ba8') : Boolean(${height} > 25) ? color('#b0bac6') : color('#ded7cb')";
    }
  },

  /** Rough building height (m) from OSM tags, with sensible per-type defaults. */
  heightFor(tags) {
    if (tags.height) {
      const h = parseFloat(tags.height);
      if (!isNaN(h) && h > 0) return h;
    }
    if (tags['building:levels']) {
      const lvls = parseFloat(tags['building:levels']);
      if (!isNaN(lvls) && lvls > 0) return lvls * 3.5;
    }
    if (
      tags.building === 'commercial' ||
      tags.building === 'apartments' ||
      tags.building === 'office'
    )
      return 16.0;
    if (tags.building === 'shed' || tags.building === 'garage') return 4.0;
    return 9.0; // ~3 storeys
  },

  /**
   * @param {{elements: Array<*>}} osmJson  raw Overpass response
   * @param {string} [style='glass']  'glass' | 'dark' | 'monochrome' | 'realistic'
   * @returns {object|null} a batched Cesium.Primitive or Cesium.PrimitiveCollection, or null if no footprints
   */
  buildPrimitive(osmJson, style = 'glass') {
    if (typeof Cesium === 'undefined' || !osmJson || !osmJson.elements)
      return null;

    const nodeMap = new Map();
    for (const el of osmJson.elements) {
      if (el.type === 'node') nodeMap.set(el.id, { lat: el.lat, lon: el.lon });
    }

    const buildingWays = [];
    for (const el of osmJson.elements) {
      if (el.type === 'way' && el.tags && el.tags.building) {
        const coords = [];
        for (const nid of el.nodes) {
          const pt = nodeMap.get(nid);
          if (pt) coords.push(pt);
        }
        if (coords.length >= 3) {
          el.coordinates = coords;
          buildingWays.push(el);
        }
      }
    }
    if (buildingWays.length === 0) return null;

    const isRealistic = style === 'realistic';
    const isTranslucent = style === 'glass';

    // For monochrome, dark, and glass: single batched primitive of extruded footprints (preserving white/glass)
    if (!isRealistic) {
      const fillColor = this.fillColor(style);
      const instances = [];

      for (let i = 0; i < buildingWays.length; i++) {
        const way = buildingWays[i];
        const degreesArray = footprintDegrees(way.coordinates);
        let hierarchy;
        try {
          hierarchy = new Cesium.PolygonHierarchy(
            Cesium.Cartesian3.fromDegreesArray(degreesArray),
          );
        } catch (_err) {
          // Skip an invalid / degenerate polygon cleanly.
          continue;
        }
        pushPolygonInstance(
          instances,
          `osm-building-${i}`,
          () =>
            new Cesium.PolygonGeometry({
              polygonHierarchy: hierarchy,
              height: 0.0,
              extrudedHeight: this.heightFor(way.tags),
              vertexFormat: Cesium.PerInstanceColorAppearance.VERTEX_FORMAT,
            }),
          fillColor,
        );
      }
      if (instances.length === 0) return null;

      return new Cesium.Primitive({
        geometryInstances: instances,
        appearance: new Cesium.PerInstanceColorAppearance({
          translucent: isTranslucent,
          closed: true,
        }),
        asynchronous: true,
      });
    }

    // Realistic procedural architectural style (Option B):
    // 1. Solid extruded facade walls & body (PolygonGeometry extruded - 100% solid on all sides)
    // 2. Contrasting roof top caps (PolygonGeometry with terracotta/slate roof tone)
    // 3. Roof edge outline silhouettes (PolygonOutlineGeometry)
    const surfaceInstances = [];
    const outlineInstances = [];
    const outlineColor = this.outlineColorFor();

    for (let i = 0; i < buildingWays.length; i++) {
      const way = buildingWays[i];
      const height = this.heightFor(way.tags);
      const wallColor = this.wallColorFor(way.tags);
      const roofColor = this.roofColorFor(way.tags);
      const degreesArray = footprintDegrees(way.coordinates);
      let hierarchy;
      try {
        hierarchy = new Cesium.PolygonHierarchy(
          Cesium.Cartesian3.fromDegreesArray(degreesArray),
        );
      } catch (_err) {
        continue;
      }

      // 1. Fully solid, closed extruded building body
      pushPolygonInstance(
        surfaceInstances,
        `osm-building-body-${i}`,
        () =>
          new Cesium.PolygonGeometry({
            polygonHierarchy: hierarchy,
            height: 0.0,
            extrudedHeight: height,
            vertexFormat: Cesium.PerInstanceColorAppearance.VERTEX_FORMAT,
          }),
        wallColor,
      );

      // 2. Contrasting roof top cap sitting cleanly on top (offset by 5cm to prevent coplanar z-fighting)
      pushPolygonInstance(
        surfaceInstances,
        `osm-building-roof-${i}`,
        () =>
          new Cesium.PolygonGeometry({
            polygonHierarchy: hierarchy,
            height: height + 0.05,
            vertexFormat: Cesium.PerInstanceColorAppearance.VERTEX_FORMAT,
          }),
        roofColor,
      );

      // 3. Roof edge outline silhouette (offset by 8cm)
      if (typeof Cesium.PolygonOutlineGeometry === 'function') {
        pushPolygonInstance(
          outlineInstances,
          `osm-building-outline-${i}`,
          () =>
            new Cesium.PolygonOutlineGeometry({
              polygonHierarchy: hierarchy,
              height: height + 0.08,
            }),
          outlineColor,
        );
      }
    }

    if (surfaceInstances.length === 0) return null;

    const surfacePrimitive = new Cesium.Primitive({
      geometryInstances: surfaceInstances,
      appearance: new Cesium.PerInstanceColorAppearance({
        closed: true,
        translucent: false,
      }),
      asynchronous: true,
    });

    if (
      outlineInstances.length > 0 &&
      typeof Cesium.PrimitiveCollection === 'function'
    ) {
      const outlinePrimitive = new Cesium.Primitive({
        geometryInstances: outlineInstances,
        appearance: new Cesium.PerInstanceColorAppearance({
          flat: true,
          translucent: true,
        }),
        asynchronous: true,
      });
      const collection = new Cesium.PrimitiveCollection();
      collection.add(surfacePrimitive);
      collection.add(outlinePrimitive);
      return collection;
    }

    return surfacePrimitive;
  },
};
