import { existsSync } from 'node:fs';
import path from 'node:path';

export function desktopProfilePath(appData, exists = existsSync) {
  const current = path.join(appData, 'Convoke');
  const legacy = path.join(appData, 'Teammates');
  // Keep the complete existing profile, including chat history and browser preferences.
  return exists(current) || !exists(legacy) ? current : legacy;
}
