// Copyright (c) 2026 Christian Nold
// Licensed under the Bio Mapping Community Licence 1.0.
// See LICENCE.md in the project root for terms.

/**
 * Plain UK English labels and walking-environment tiers for OpenStreetMap
 * `highway=*` road classes.
 *
 * Raw OSM tags (`trunk`, `primary`, `unclassified`, `living_street`,
 * `footway`, …) stay intact in CSV exports and `pt.osm_road_class` for data
 * compatibility, while UI views translate them into meaningful UK English and
 * group them into walking-environment tiers so the Roads Profile has enough
 * data per category to say something useful.
 */

const ROAD_LABELS = {
  motorway: 'Motorway',
  motorway_link: 'Motorway slip road',
  trunk: 'Major A-road',
  trunk_link: 'Major A-road slip road',
  primary: 'Main A-road',
  primary_link: 'Main A-road slip road',
  secondary: 'B-road / Main local road',
  secondary_link: 'B-road slip road',
  tertiary: 'Local through-road',
  tertiary_link: 'Local through-road slip road',
  unclassified: 'Minor road / Lane',
  residential: 'Residential street',
  living_street: 'Home zone / Shared street',
  service: 'Access road / Alley',
  pedestrian: 'Pedestrianised street / Square',
  footway: 'Traffic-free footpath',
  path: 'Unpaved / Park path',
  cycleway: 'Cycle path',
  track: 'Track / Bridleway',
  bridleway: 'Bridleway',
  steps: 'Steps',
  none: 'Open ground / Off-path',
};

const TIERS = {
  major_roads: {
    key: 'major_roads',
    label: 'Major roads',
    description:
      'Motorways and A-roads — heavy or fast traffic, noise, and major crossings.',
  },
  busy_local_roads: {
    key: 'busy_local_roads',
    label: 'Busy local roads',
    description:
      'B-roads and local through-roads — high streets, buses, and steady traffic.',
  },
  quiet_streets: {
    key: 'quiet_streets',
    label: 'Quiet streets',
    description:
      'Residential streets, minor roads, home zones, and access lanes — low local traffic.',
  },
  traffic_free: {
    key: 'traffic_free',
    label: 'Traffic-free paths',
    description:
      'Pedestrianised areas, footpaths, park/canal paths, cycle paths, and tracks (more than 25 m from motor traffic).',
  },
  steps: {
    key: 'steps',
    label: 'Steps',
    description:
      'Flights of steps or stairs — kept separate because climbing raises skin conductance through physical effort.',
  },
  open_ground: {
    key: 'open_ground',
    label: 'Open ground',
    description:
      'Parks, fields, or open space away from mapped roads and paths.',
  },
};

const TAG_TO_TIER_KEY = {
  motorway: 'major_roads',
  motorway_link: 'major_roads',
  trunk: 'major_roads',
  trunk_link: 'major_roads',
  primary: 'major_roads',
  primary_link: 'major_roads',

  secondary: 'busy_local_roads',
  secondary_link: 'busy_local_roads',
  tertiary: 'busy_local_roads',
  tertiary_link: 'busy_local_roads',

  residential: 'quiet_streets',
  unclassified: 'quiet_streets',
  living_street: 'quiet_streets',
  service: 'quiet_streets',

  pedestrian: 'traffic_free',
  footway: 'traffic_free',
  path: 'traffic_free',
  cycleway: 'traffic_free',
  track: 'traffic_free',
  bridleway: 'traffic_free',

  steps: 'steps',
  none: 'open_ground',
};

const hasOwn = (obj, key) => Object.hasOwn(obj, key);

function formatDuration(seconds) {
  const s = Math.max(0, Math.round(seconds));
  if (s < 60) return `${s} s`;
  const m = Math.floor(s / 60);
  const rem = s % 60;
  return rem > 0 ? `${m} min ${rem} s` : `${m} min`;
}

export const RoadTypes = {
  /**
   * Plain UK English label for a single OSM `highway` tag. Unknown or custom
   * tags (e.g. from an imported CSV) are returned as-is so callers can escape
   * and display them safely.
   */
  label(rawClass) {
    if (rawClass == null) return '';
    const str = String(rawClass);
    const key = str.toLowerCase();
    return hasOwn(ROAD_LABELS, key) ? ROAD_LABELS[key] : str;
  },

  /**
   * Walking-environment tier for a single OSM `highway` tag:
   * `{ key, label, description }`. Unknown/custom tags form their own tier
   * rather than being silently merged or dropped.
   */
  tierFor(rawClass) {
    if (rawClass == null) return null;
    const str = String(rawClass);
    const key = str.toLowerCase();
    if (hasOwn(TAG_TO_TIER_KEY, key)) {
      return TIERS[TAG_TO_TIER_KEY[key]];
    }
    return { key: str, label: str, description: '' };
  },

  /**
   * Hover tooltip text for a road-profile tier row: plain-English description
   * plus the specific UK-English road types actually walked in that tier.
   */
  tierTooltip(profileRow) {
    if (!profileRow) return '';
    const parts = [];
    if (profileRow.description) {
      parts.push(`${profileRow.name}: ${profileRow.description}`);
    } else {
      parts.push(String(profileRow.name || ''));
    }
    if (
      Array.isArray(profileRow.breakdown) &&
      profileRow.breakdown.length > 0
    ) {
      const items = profileRow.breakdown.map((b) => {
        const osmTag = b.raw && b.raw !== b.label ? ` [OSM: ${b.raw}]` : '';
        return `${b.label}${osmTag} (${formatDuration(b.timeSpent)})`;
      });
      parts.push(`In this walk: ${items.join(', ')}`);
    }
    return parts.join('\n');
  },

  formatDuration,
};
