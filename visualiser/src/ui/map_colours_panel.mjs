/**
 * The Map Display panel's Colours and Colour Spread choices, for Single and
 * Collective view. Both lists are built from GRADIENTS and SPREADS, so an entry
 * added there appears here by itself.
 */
import { AppState } from '../core/app_state.mjs';
import { SPREADS } from '../map/color_spreads.mjs';
import { GRADIENTS, Gradients } from '../map/gradients.mjs';
import { MapColors } from '../map/map_colors.mjs';

/** The two lists. `setting` is the map manager's property that each one sets. */
const LISTS = [
  { fieldset: 'gradientChoices', setting: 'gradient', choices: GRADIENTS },
  { fieldset: 'spreadChoices', setting: 'spread', choices: SPREADS },
];

const fieldsetOf = (list) =>
  /** @type {HTMLFieldSetElement} */ (document.getElementById(list.fieldset));

function buildChoice(setting, id, { label, help }) {
  const row = document.createElement('label');
  row.className = 'radio-option';
  const radio = document.createElement('input');
  radio.type = 'radio';
  radio.name = setting;
  radio.value = id;
  const name = document.createElement('span');
  name.className = 'toggle-label';
  name.textContent = label;
  row.append(radio, name);
  if (setting === 'gradient') {
    const bar = document.createElement('span');
    bar.className = 'gradient-bar';
    bar.style.background = Gradients.css(id);
    row.append(bar);
  }
  if (!help) return [row];
  const text = document.createElement('p');
  text.className = 'help-text';
  text.textContent = help;
  return [row, text];
}

export const MapColoursPanel = {
  /** @param {() => void} recolour - redraws the map in the new colours */
  init(recolour) {
    for (const list of LISTS) {
      const fieldset = fieldsetOf(list);
      for (const [id, choice] of Object.entries(list.choices)) {
        fieldset.append(...buildChoice(list.setting, id, choice));
      }
      fieldset.addEventListener('change', (e) => {
        if (!AppState.mapManager) return;
        AppState.mapManager[list.setting] = /** @type {HTMLInputElement} */ (
          e.target
        ).value;
        recolour();
      });
    }
    AppState.on('map:rendered', MapColoursPanel.sync);
    MapColoursPanel.sync();
  },

  /**
   * Tick the choices in use, and grey the lists out while the map shows a
   * colouring with fixed colours of its own.
   */
  sync() {
    const mm = AppState.mapManager;
    if (!mm) return;
    const applies =
      AppState.viewMode === 'collective' ||
      MapColors.CHOICE_METRICS.has(mm.activeColoringMetric);
    for (const list of LISTS) {
      const fieldset = fieldsetOf(list);
      fieldset.disabled = !applies;
      for (const radio of fieldset.querySelectorAll('input')) {
        radio.checked = radio.value === mm[list.setting];
      }
    }
    document.getElementById('mapColoursNote').hidden = applies;
  },
};
