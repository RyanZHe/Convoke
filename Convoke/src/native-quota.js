import { unavailableUsage } from './usage.js';

// Do not exchange SDK keys for web sessions or call Cursor's private dashboard RPCs.
// The supported SDK still provides per-agent/per-run usage through agent.getUsage().
export async function readCursorSdkQuota() {
  return unavailableUsage('cursor-agent', 'Cursor plan quota is not exposed by the supported SDK. Per-turn token usage and cost are still recorded after each reply.');
}
