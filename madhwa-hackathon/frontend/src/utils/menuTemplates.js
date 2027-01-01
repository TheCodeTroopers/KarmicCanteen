import { doc, getDoc, setDoc } from 'firebase/firestore';
import { db } from '../firebase/config';

const TEMPLATES_REF = () => doc(db, 'defaultMenu', 'templates');

const normalizeItem = (item) => {
  if (typeof item === 'string') return { name: item.trim(), available: true };
  return { name: String(item?.name || '').trim(), available: item?.available !== false };
};

export const normalizeTemplateMeals = (menuObj = {}) => ({
  breakfast: (menuObj.breakfast || []).map(normalizeItem).filter((i) => i.name),
  lunch: (menuObj.lunch || []).map(normalizeItem).filter((i) => i.name),
  snacks: (menuObj.snacks || []).map(normalizeItem).filter((i) => i.name),
  dinner: (menuObj.dinner || []).map(normalizeItem).filter((i) => i.name),
});

export const countTemplateItems = (menuObj = {}) =>
  ['breakfast', 'lunch', 'snacks', 'dinner'].reduce(
    (sum, key) => sum + (Array.isArray(menuObj[key]) ? menuObj[key].length : 0),
    0
  );

export async function loadMenuTemplates() {
  const snap = await getDoc(TEMPLATES_REF());
  if (!snap.exists()) return [];
  const list = snap.data()?.templates;
  if (!Array.isArray(list)) return [];
  return [...list].sort((a, b) => String(b.updatedAt || '').localeCompare(String(a.updatedAt || '')));
}

export async function saveMenuTemplate({ name, menu }) {
  const trimmed = String(name || '').trim();
  if (!trimmed) throw new Error('Please enter a template name.');
  const normalized = normalizeTemplateMeals(menu);
  if (countTemplateItems(normalized) === 0) {
    throw new Error('Add at least one menu item before saving a template.');
  }

  const existing = await loadMenuTemplates();
  const now = new Date().toISOString();
  const matchIndex = existing.findIndex((t) => String(t.name || '').toLowerCase() === trimmed.toLowerCase());
  const id = matchIndex >= 0
    ? existing[matchIndex].id
    : `tpl_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;

  const entry = { id, name: trimmed, ...normalized, updatedAt: now };
  const next = matchIndex >= 0
    ? existing.map((item, idx) => (idx === matchIndex ? entry : item))
    : [entry, ...existing];

  await setDoc(TEMPLATES_REF(), { templates: next, updatedAt: now });
  return next;
}

export async function deleteMenuTemplate(id) {
  const existing = await loadMenuTemplates();
  const next = existing.filter((t) => t.id !== id);
  await setDoc(TEMPLATES_REF(), { templates: next, updatedAt: new Date().toISOString() });
  return next;
}
