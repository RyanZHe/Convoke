export const TEMPLATE_TYPES = ['text', 'multiline', 'number', 'boolean'];
const FIELD_NAME = /^[a-z][a-z0-9_]{0,39}$/;
const PLACEHOLDER = /\{\{\s*([a-z][a-z0-9_]{0,39})\s*\}\}/g;

export function normalizePromptTemplate({ name, body, fields, mode, preset, skills }, { presetCount, skillIds }) {
  if (typeof name !== 'string' || !name.trim() || name.length > 100 || typeof body !== 'string' || !body.trim() || body.length > 12000) throw new Error('Enter a name and up to 12,000 characters of prompt text.');
  if (!['ask', 'compare', 'fusion'].includes(mode)) throw new Error('Choose Ask, Compare or Synthesize.');
  if (preset !== null && (!Number.isInteger(preset) || preset < 0 || preset >= presetCount)) throw new Error('Choose an available model preset.');
  if (!Array.isArray(fields) || fields.length > 12 || fields.some(item => !item || typeof item.key !== 'string' || !FIELD_NAME.test(item.key) || !TEMPLATE_TYPES.includes(item.type))) throw new Error('Use up to 12 unique fields with valid names and types.');
  const keys = new Set(fields.map(item => item.key));
  const placeholders = new Set([...body.matchAll(PLACEHOLDER)].map(([, key]) => key));
  if (keys.size !== fields.length || keys.size !== placeholders.size || [...keys].some(key => !placeholders.has(key))) throw new Error('Declare each placeholder exactly once in the field list.');
  if (!Array.isArray(skills) || skills.length > skillIds.size || skills.some(id => !skillIds.has(id))) throw new Error('Choose skills from workspace settings.');
  return { name: name.trim(), body: body.trim(), fields: fields.map(({ key, type }) => ({ key, type })), mode, preset, skills: [...new Set(skills)] };
}

export function expandPromptTemplate(template, values) {
  const replacements = new Map();
  for (const { key, type } of template.fields) {
    const value = values?.[key];
    if (type === 'boolean' && typeof value === 'boolean') replacements.set(key, String(value));
    else if (type === 'number' && typeof value === 'number' && Number.isFinite(value)) replacements.set(key, String(value));
    else if (['text', 'multiline'].includes(type) && typeof value === 'string' && value.trim() && value.length <= 12000 && (type !== 'text' || !/[\r\n]/.test(value))) replacements.set(key, value.trim());
    else throw new Error('Enter a valid value for ' + key + '.');
  }
  const prompt = template.body.replace(PLACEHOLDER, (_match, key) => replacements.get(key));
  if (prompt.length > 60000) throw new Error('The expanded prompt is too long.');
  return prompt;
}
