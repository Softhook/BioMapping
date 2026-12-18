/**
 * live.html's entry point. Imports GSRLiveView (which pulls in the rest of
 * the live-view module graph via ES imports) and mounts it into #liveRoot.
 * Unlike app_entry.mjs, nothing needs to go on `window`.
 */
import { GSRLiveView } from './live/live_view.mjs';

GSRLiveView.mount(document.getElementById('liveRoot'));
