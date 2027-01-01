import { api } from '../../utils/api';
import { menuApiEnabled } from '../../utils/menuApi';
// src/components/Admin/DefaultMenuManager.jsx

/**
 * Manages the "Default Menu" — recurring weekday menu templates stored in Firestore.
 *
 * Firestore Document Path:
 *   menus/default (primary), dailyStaples/config (secondary), defaultMenu/config (tertiary)
 *
 * Schema:
 *   - weekdays: { monday, tuesday, wednesday, thursday, friday, saturday }
 *     Each weekday has { breakfast, lunch, snacks, dinner } arrays of { name, available }
 *   - Top-level breakfast/lunch/snacks/dinner fields are preserved for legacy compatibility.
 *   - Sunday is a permanent weekly holiday (Holiday – No Meals).
 */

import { useState, useEffect } from 'react';
import { doc, getDoc, setDoc } from 'firebase/firestore';
import { db } from '../../firebase/config';
import { cacheDocument, docCacheKey } from '../../utils/indexedDbCache';
import { WEEKDAY_KEYS, WEEKDAY_LABELS, hasAnyMealItems } from '../../utils/dateUtils';
import {
  Coffee,
  Soup,
  Cookie,
  ChefHat,
  Info,
  Check,
  AlertTriangle,
  Save,
  UtensilsCrossed,
  Sparkles,
  X,
  Trash2,
  Copy,
  CalendarDays,
  BookmarkPlus,
  Bookmark
} from 'lucide-react';
import {
  loadMenuTemplates,
  saveMenuTemplate,
  deleteMenuTemplate,
  countTemplateItems
} from '../../utils/menuTemplates';
import MenuManager from './MenuManager';
import './DefaultMenuManager.css';

const MEAL_TYPES = [
  {
    key: 'breakfast',
    label: 'Breakfast',
    icon: Coffee,
    placeholder: 'Add default breakfast item...'
  },
  {
    key: 'lunch',
    label: 'Lunch',
    icon: Soup,
    placeholder: 'Add default lunch item...'
  },
  {
    key: 'snacks',
    label: 'Snacks',
    icon: Cookie,
    placeholder: 'Add default snacks item...'
  },
  {
    key: 'dinner',
    label: 'Dinner',
    icon: ChefHat,
    placeholder: 'Add default dinner item...'
  }
];

const createEmptyMenu = () => ({
  breakfast: [],
  lunch: [],
  snacks: [],
  dinner: []
});

const createEmptyWeekdays = () =>
  WEEKDAY_KEYS.reduce((acc, day) => {
    acc[day] = createEmptyMenu();
    return acc;
  }, {});

const normalizeMenuItem = (item) => {
  if (typeof item === 'string') {
    return {
      name: item,
      available: true
    };
  }

  return {
    name: item?.name || '',
    available: item?.available !== false
  };
};

const normalizeMealGroup = (menuObj) => ({
  breakfast: (menuObj?.breakfast || []).map(normalizeMenuItem),
  lunch: (menuObj?.lunch || []).map(normalizeMenuItem),
  snacks: (menuObj?.snacks || []).map(normalizeMenuItem),
  dinner: (menuObj?.dinner || []).map(normalizeMenuItem)
});

const DefaultMenuManager = () => {
  const [editorMode, setEditorMode] = useState('weekly'); // 'weekly' | 'date'
  const [selectedDay, setSelectedDay] = useState('monday');
  const [weeklyMenus, setWeeklyMenus] = useState(createEmptyWeekdays);
  const [configuredDays, setConfiguredDays] = useState(() => new Set());
  const [legacyMenu, setLegacyMenu] = useState(createEmptyMenu);
  const [confirmAction, setConfirmAction] = useState(null); // null | 'apply-all' | 'clear-day' | 'clear-all'
  const [currentItem, setCurrentItem] = useState({
    breakfast: '',
    lunch: '',
    snacks: '',
    dinner: ''
  });
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [hasUnsavedChanges, setHasUnsavedChanges] = useState(false);
  const [message, setMessage] = useState({ type: '', text: '' });
  const [templates, setTemplates] = useState([]);
  const [templateModalOpen, setTemplateModalOpen] = useState(false);
  const [templateName, setTemplateName] = useState('');
  const [templateSaving, setTemplateSaving] = useState(false);
  const [activeTemplate, setActiveTemplate] = useState(null); // { id, name }
  const [templateUpdatePrompt, setTemplateUpdatePrompt] = useState(null); // { id, name, menu }

  const refreshTemplates = async () => {
    try {
      setTemplates(await loadMenuTemplates());
    } catch (error) {
      console.error('Error loading menu templates:', error);
    }
  };

  useEffect(() => {
    refreshTemplates();
  }, []);

  useEffect(() => {
    const loadDefaultMenu = async () => {
      try {
        setLoading(true);
        let data;
        if (menuApiEnabled) {
          data = await api('/default-menus');
        } else {
          for (const [collection, id] of [['menus', 'default'], ['defaultMenu', 'config'], ['dailyStaples', 'config']]) {
            const snap = await getDoc(doc(db, collection, id));
            if (snap.exists()) {
              data = snap.data();
              break;
            }
          }
        }
        if (data) {
          const normalizedLegacy = normalizeMealGroup(data);
          setLegacyMenu(normalizedLegacy);

          const nextWeekdays = createEmptyWeekdays();
          const nextConfigured = new Set();

          WEEKDAY_KEYS.forEach((day) => {
            if (data.weekdays?.[day] && typeof data.weekdays[day] === 'object') {
              nextWeekdays[day] = normalizeMealGroup(data.weekdays[day]);
              nextConfigured.add(day);
            }
          });

          setWeeklyMenus(nextWeekdays);
          setConfiguredDays(nextConfigured);
        } else {
          setLegacyMenu(createEmptyMenu());
          setWeeklyMenus(createEmptyWeekdays());
          setConfiguredDays(new Set());
        }
      } catch (error) {
        console.error('Error loading default menu:', error);
        showMessage('error', 'Failed to load Default Menu from Firestore');
      } finally {
        setLoading(false);
      }
    };

    loadDefaultMenu();
  }, []);

  const showMessage = (type, text) => {
    setMessage({ type, text });
    setTimeout(() => setMessage({ type: '', text: '' }), 4000);
  };

  const activeMenu = weeklyMenus[selectedDay] || createEmptyMenu();

  const updateSelectedDayMenu = (updater) => {
    setWeeklyMenus((prev) => ({
      ...prev,
      [selectedDay]: updater(prev[selectedDay] || createEmptyMenu())
    }));
    setConfiguredDays((prev) => {
      const next = new Set(prev);
      next.add(selectedDay);
      return next;
    });
    setHasUnsavedChanges(true);
  };

  const handleDayChange = (dayKey) => {
    setSelectedDay(dayKey);
    setCurrentItem({ breakfast: '', lunch: '', snacks: '', dinner: '' });
  };

  const handleApplyLegacyToDay = () => {
    if (!hasAnyMealItems(legacyMenu)) return;
    updateSelectedDayMenu(() => normalizeMealGroup(legacyMenu));
    showMessage('info', `Copied legacy default menu into ${WEEKDAY_LABELS[selectedDay]}. Click Save to persist.`);
  };

  const handleSaveAsTemplate = async (e) => {
    e.preventDefault();
    if (templateSaving) return;
    try {
      setTemplateSaving(true);
      const next = await saveMenuTemplate({ name: templateName, menu: activeMenu });
      const savedName = templateName.trim();
      const savedEntry = next.find((t) => String(t.name || '').toLowerCase() === savedName.toLowerCase());
      setTemplates(next);
      if (savedEntry) setActiveTemplate({ id: savedEntry.id, name: savedEntry.name });
      showMessage('success', `Saved menu template "${savedName}". You can reuse it anytime!`);
      setTemplateName('');
      setTemplateModalOpen(false);
    } catch (error) {
      showMessage('error', error.message || 'Failed to save menu template.');
    } finally {
      setTemplateSaving(false);
    }
  };

  const handleApplyTemplateToDay = (tpl) => {
    setActiveTemplate({ id: tpl.id, name: tpl.name });
    updateSelectedDayMenu(() => normalizeMealGroup(tpl));
    showMessage('info', `Loaded "${tpl.name}" into ${WEEKDAY_LABELS[selectedDay]}. Click Save Weekly Menus to persist.`);
  };

  const persistWeeklyMenus = async (nextWeeklyMenus, nextConfiguredDays, nextLegacyMenu, successMsg) => {
    try {
      setSaving(true);

      const weekdaysPayload = {};
      WEEKDAY_KEYS.forEach((day) => {
        if (nextConfiguredDays.has(day) || hasAnyMealItems(nextWeeklyMenus[day])) {
          weekdaysPayload[day] = normalizeMealGroup(nextWeeklyMenus[day]);
        }
      });

      const topLevelSource = hasAnyMealItems(nextLegacyMenu)
        ? nextLegacyMenu
        : weekdaysPayload.monday || createEmptyMenu();

      const payload = {
        breakfast: topLevelSource.breakfast.map(normalizeMenuItem),
        lunch: topLevelSource.lunch.map(normalizeMenuItem),
        snacks: topLevelSource.snacks.map(normalizeMenuItem),
        dinner: topLevelSource.dinner.map(normalizeMenuItem),
        weekdays: weekdaysPayload,
        updatedAt: new Date().toISOString()
      };

      if (menuApiEnabled) {
        await api('/default-menus', { method: 'PUT', body: payload });
      } else {
        await setDoc(doc(db, 'menus', 'default'), payload);
        await cacheDocument(docCacheKey('menus', 'default'), payload);
        for (const col of ['dailyStaples', 'defaultMenu']) {
          try {
            await setDoc(doc(db, col, 'config'), payload);
            await cacheDocument(docCacheKey(col, 'config'), payload);
          } catch (error) {
            console.warn('Could not update secondary menu', col, error);
          }
        }
      }
      setHasUnsavedChanges(false);
      showMessage('success', successMsg);
      return true;
    } catch (error) {
      console.error('Error saving default menu:', error);
      showMessage('error', `Failed to save Default Menu: ${error.message || 'Permission denied'}`);
      return false;
    } finally {
      setSaving(false);
    }
  };

  const handleApplyTemplateToAll = async (tpl) => {
    const source = normalizeMealGroup(tpl);
    const nextWeekdays = WEEKDAY_KEYS.reduce((acc, day) => {
      acc[day] = normalizeMealGroup(source);
      return acc;
    }, {});
    const nextConfigured = new Set(WEEKDAY_KEYS);
    setWeeklyMenus(nextWeekdays);
    setLegacyMenu(normalizeMealGroup(source));
    setConfiguredDays(nextConfigured);
    setActiveTemplate({ id: tpl.id, name: tpl.name });
    await persistWeeklyMenus(
      nextWeekdays,
      nextConfigured,
      source,
      `Applied "${tpl.name}" to all days (Mon–Sat) and saved!`
    );
  };

  const handleDeleteTemplate = async (tpl) => {
    if (!window.confirm(`Delete saved template "${tpl.name}"?`)) return;
    try {
      setTemplates(await deleteMenuTemplate(tpl.id));
      if (activeTemplate?.id === tpl.id) setActiveTemplate(null);
      showMessage('success', `Deleted template "${tpl.name}".`);
    } catch (error) {
      showMessage('error', error.message || 'Failed to delete template.');
    }
  };

  const handleConfirmBulkAction = async () => {
    const action = confirmAction;
    setConfirmAction(null);
    if (action === 'apply-all') {
      const source = normalizeMealGroup(weeklyMenus[selectedDay] || createEmptyMenu());
      const nextWeekdays = WEEKDAY_KEYS.reduce((acc, day) => {
        acc[day] = normalizeMealGroup(source);
        return acc;
      }, {});
      const nextConfigured = new Set(WEEKDAY_KEYS);
      setWeeklyMenus(nextWeekdays);
      setLegacyMenu(normalizeMealGroup(source));
      setConfiguredDays(nextConfigured);
      await persistWeeklyMenus(
        nextWeekdays,
        nextConfigured,
        source,
        `Applied ${WEEKDAY_LABELS[selectedDay]}'s menu to all days (Mon–Sat) and saved!`
      );
    } else if (action === 'clear-all') {
      const nextWeekdays = createEmptyWeekdays();
      const nextConfigured = new Set(WEEKDAY_KEYS);
      const nextLegacy = createEmptyMenu();
      setWeeklyMenus(nextWeekdays);
      setLegacyMenu(nextLegacy);
      setConfiguredDays(nextConfigured);
      setActiveTemplate(null);
      setCurrentItem({ breakfast: '', lunch: '', snacks: '', dinner: '' });
      await persistWeeklyMenus(
        nextWeekdays,
        nextConfigured,
        nextLegacy,
        'Cleared all weekday menus (Mon–Sat) and saved!'
      );
    }
  };

  const handleAddItem = (mealType) => {
    const itemName = currentItem[mealType].trim();

    if (!itemName) {
      showMessage('error', 'Please enter an item name');
      return;
    }

    const alreadyExists = activeMenu[mealType].some(
      (existing) => existing.name.toLowerCase() === itemName.toLowerCase()
    );

    if (alreadyExists) {
      showMessage('error', `This item is already in ${WEEKDAY_LABELS[selectedDay]}'s menu`);
      return;
    }

    updateSelectedDayMenu((dayMenu) => ({
      ...dayMenu,
      [mealType]: [
        ...dayMenu[mealType],
        {
          name: itemName,
          available: true
        }
      ]
    }));

    setCurrentItem((prev) => ({
      ...prev,
      [mealType]: ''
    }));
  };

  const handleRemoveItem = (mealType, index) => {
    updateSelectedDayMenu((dayMenu) => ({
      ...dayMenu,
      [mealType]: dayMenu[mealType].filter((_, i) => i !== index)
    }));
  };

  const handleAvailabilityChange = (mealType, index) => {
    updateSelectedDayMenu((dayMenu) => ({
      ...dayMenu,
      [mealType]: dayMenu[mealType].map((item, i) =>
        i === index ? { ...item, available: !item.available } : item
      )
    }));
  };

  const handleSave = async () => {
    const saved = await persistWeeklyMenus(
      weeklyMenus,
      configuredDays,
      legacyMenu,
      'Weekly default menus saved successfully!'
    );
    if (saved && activeTemplate && templates.some((t) => t.id === activeTemplate.id) && getDayTotalItems(selectedDay) > 0) {
      setTemplateUpdatePrompt({
        id: activeTemplate.id,
        name: activeTemplate.name,
        menu: normalizeMealGroup(activeMenu)
      });
    }
  };

  const handleConfirmUpdateTemplate = async () => {
    if (!templateUpdatePrompt || templateSaving) return;
    try {
      setTemplateSaving(true);
      const next = await saveMenuTemplate({
        name: templateUpdatePrompt.name,
        menu: templateUpdatePrompt.menu
      });
      setTemplates(next);
      showMessage('success', `Updated saved template "${templateUpdatePrompt.name}"!`);
      setTemplateUpdatePrompt(null);
    } catch (error) {
      showMessage('error', error.message || 'Failed to update saved template.');
    } finally {
      setTemplateSaving(false);
    }
  };

  const getDayTotalItems = (dayKey) => {
    const dayMenu = weeklyMenus[dayKey] || createEmptyMenu();
    return (
      dayMenu.breakfast.length +
      dayMenu.lunch.length +
      dayMenu.snacks.length +
      dayMenu.dinner.length
    );
  };

  const getTotalAllDaysItems = () =>
    WEEKDAY_KEYS.reduce((sum, day) => sum + getDayTotalItems(day), 0);

  const isUsingLegacyFallback =
    !configuredDays.has(selectedDay) &&
    getDayTotalItems(selectedDay) === 0 &&
    hasAnyMealItems(legacyMenu);

  if (loading && editorMode === 'weekly') {
    return (
      <div className="default-menu-manager loading">
        <div className="spinner"></div>
        <p>Loading Default Menu from Firestore...</p>
      </div>
    );
  }

  return (
    <div className="default-menu-manager">
      <div className="menu-mode-switch" role="tablist" aria-label="Menu editor mode">
        <button
          type="button"
          role="tab"
          aria-selected={editorMode === 'weekly'}
          className={`menu-mode-btn ${editorMode === 'weekly' ? 'active' : ''}`}
          onClick={() => setEditorMode('weekly')}
        >
          <UtensilsCrossed size={16} />
          <span>Weekly Default (Mon–Sat)</span>
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={editorMode === 'date'}
          className={`menu-mode-btn ${editorMode === 'date' ? 'active' : ''}`}
          onClick={() => setEditorMode('date')}
        >
          <CalendarDays size={16} />
          <span>Specific Date Menu</span>
        </button>
      </div>

      {editorMode === 'date' ? (
        <MenuManager onTemplatesChanged={setTemplates} />
      ) : (
        <>
          <div className="manager-header">
            <div className="header-info">
              <h2>
                <UtensilsCrossed size={22} style={{ color: 'var(--accent-primary)', verticalAlign: 'middle', marginRight: '8px' }} />
                Weekly Default Menu Management
              </h2>
              <p className="subtitle">
                Configure menus for specific days (Mon–Sat), apply one day to all, or switch to Specific Date Menu to override any calendar date.
              </p>
            </div>

            <div className="default-menu-header-actions">
              <button
                type="button"
                className="btn btn-secondary menu-utility-btn"
                onClick={() => {
                  setTemplateName('');
                  setTemplateModalOpen(true);
                }}
                disabled={saving || getDayTotalItems(selectedDay) === 0}
                title={`Save ${WEEKDAY_LABELS[selectedDay]}'s menu as a reusable template`}
              >
                <BookmarkPlus size={15} />
                <span>Save as Template</span>
              </button>
              <button
                type="button"
                className="btn btn-secondary menu-utility-btn"
                onClick={() => setConfirmAction('apply-all')}
                disabled={saving || getDayTotalItems(selectedDay) === 0}
                title={`Copy ${WEEKDAY_LABELS[selectedDay]}'s menu to Monday–Saturday`}
              >
                <Copy size={15} />
                <span>Apply to All Days</span>
              </button>
              <button
                type="button"
                className="btn btn-secondary menu-utility-btn is-danger-outline"
                onClick={() => setConfirmAction('clear-all')}
                disabled={saving || (getTotalAllDaysItems() === 0 && !hasAnyMealItems(legacyMenu))}
                title="Clear all items across Monday–Saturday"
              >
                <Trash2 size={15} />
                <span>Clear All</span>
              </button>
            </div>
          </div>

      {message.text && (
        <div className={`message ${message.type}`}>
          {message.type === 'success' && <Check size={16} style={{ marginRight: '6px' }} />}
          {message.type === 'error' && <AlertTriangle size={16} style={{ marginRight: '6px' }} />}
          {message.type === 'info' && <Info size={16} style={{ marginRight: '6px' }} />}
          {message.text}
        </div>
      )}

      {/* Saved Reusable Menu Templates */}
      {templates.length > 0 && (
        <div className="saved-templates-panel">
          <div className="saved-templates-header">
            <Bookmark size={16} />
            <strong>Saved Menu Templates ({templates.length})</strong>
            <span>Reuse any saved menu on one day or across Mon–Sat</span>
          </div>
          <div className="saved-templates-list">
            {templates.map((tpl) => (
              <div key={tpl.id} className="saved-template-card">
                <div className="saved-template-info">
                  <strong>{tpl.name}</strong>
                  <span>{countTemplateItems(tpl)} items</span>
                </div>
                <div className="saved-template-actions">
                  <button
                    type="button"
                    className="btn-tpl-action"
                    onClick={() => handleApplyTemplateToDay(tpl)}
                    title={`Load "${tpl.name}" into ${WEEKDAY_LABELS[selectedDay]}`}
                  >
                    Use on {WEEKDAY_LABELS[selectedDay].slice(0, 3)}
                  </button>
                  <button
                    type="button"
                    className="btn-tpl-action is-primary"
                    onClick={() => handleApplyTemplateToAll(tpl)}
                    title={`Apply "${tpl.name}" to Monday–Saturday`}
                  >
                    All Days
                  </button>
                  <button
                    type="button"
                    className="btn-tpl-delete"
                    onClick={() => handleDeleteTemplate(tpl)}
                    title={`Delete "${tpl.name}"`}
                    aria-label={`Delete template ${tpl.name}`}
                  >
                    <X size={14} />
                  </button>
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Weekday Tabs (Monday - Saturday) */}
      <div className="weekday-tabs-bar" role="tablist" aria-label="Weekday Default Menus">
        {WEEKDAY_KEYS.map((dayKey) => {
          const count = getDayTotalItems(dayKey);
          const isActive = selectedDay === dayKey;
          return (
            <button
              key={dayKey}
              type="button"
              role="tab"
              aria-selected={isActive}
              className={`weekday-tab-btn ${isActive ? 'active' : ''}`}
              onClick={() => handleDayChange(dayKey)}
            >
              <span className="weekday-tab-label">{WEEKDAY_LABELS[dayKey]}</span>
              <span className="weekday-tab-count">{count}</span>
            </button>
          );
        })}
      </div>

      <div className="stats-summary">
        <div className="stat-pill">
          <Sparkles size={14} style={{ color: 'var(--accent-primary)' }} />
          <span>
            {WEEKDAY_LABELS[selectedDay]} Items: <strong>{getDayTotalItems(selectedDay)}</strong>
          </span>
        </div>

        {isUsingLegacyFallback && (
          <div className="stat-pill legacy-fallback-pill">
            <Info size={14} style={{ color: 'var(--accent-primary)' }} />
            <span>Currently falling back to legacy generic default menu.</span>
            <button
              type="button"
              className="btn-copy-legacy"
              onClick={handleApplyLegacyToDay}
            >
              Copy Legacy to {WEEKDAY_LABELS[selectedDay]}
            </button>
          </div>
        )}
      </div>

      <div className="meals-grid">
        {MEAL_TYPES.map((meal) => {
          const { key, label, icon: Icon, placeholder } = meal;
          return (
            <div key={key} className="meal-card">
              <div className="meal-card-header">
                <div className="header-title">
                  <Icon size={18} style={{ color: 'var(--accent-primary)', marginRight: '8px' }} />
                  <h3>{label}</h3>
                </div>
                <span className="count-badge">{activeMenu[key].length} items</span>
              </div>

              <div className="add-item-form">
                <input
                  type="text"
                  placeholder={`${placeholder} (${WEEKDAY_LABELS[selectedDay]})`}
                  value={currentItem[key]}
                  onChange={(e) =>
                    setCurrentItem((prev) => ({ ...prev, [key]: e.target.value }))
                  }
                  onKeyPress={(e) => e.key === 'Enter' && handleAddItem(key)}
                />
                <button
                  className="btn btn-primary add-btn"
                  onClick={() => handleAddItem(key)}
                >
                  Add
                </button>
              </div>

              <div className="items-list">
                {activeMenu[key].length === 0 ? (
                  <p className="empty-text">
                    No items configured for {WEEKDAY_LABELS[selectedDay]} {label}
                  </p>
                ) : (
                  activeMenu[key].map((item, index) => (
                    <div key={index} className="item-row">
                      <span className="item-name" title={item.name}>{item.name}</span>

                      <div className="item-controls">
                        <label className="availability-toggle">
                          <input
                            type="checkbox"
                            checked={item.available}
                            onChange={() => handleAvailabilityChange(key, index)}
                          />
                          <span className="toggle-label">
                            {item.available ? 'Available' : 'Unavailable'}
                          </span>
                        </label>

                        <button
                          className="btn-remove"
                          onClick={() => handleRemoveItem(key, index)}
                          title="Remove item"
                        >
                          <X size={16} />
                        </button>
                      </div>
                    </div>
                  ))
                )}
              </div>
            </div>
          );
        })}
      </div>

      {hasUnsavedChanges && (
        <div className="default-menu-save-bar">
          <span className="unsaved-hint">You have unsaved changes</span>
          <button
            type="button"
            className="btn btn-primary save-btn"
            onClick={handleSave}
            disabled={saving}
          >
            <Save size={16} style={{ marginRight: '6px' }} />
            {saving ? 'Saving...' : 'Save Weekly Menus'}
          </button>
        </div>
      )}
        </>
      )}

      {templateModalOpen && (
        <div className="menu-confirm-overlay" onClick={() => !templateSaving && setTemplateModalOpen(false)}>
          <form
            className="menu-confirm-card"
            role="dialog"
            aria-modal="true"
            onClick={(e) => e.stopPropagation()}
            onSubmit={handleSaveAsTemplate}
          >
            <h3>Save Menu as Template</h3>
            <p>
              Save <strong>{WEEKDAY_LABELS[selectedDay]}</strong>&apos;s menu ({getDayTotalItems(selectedDay)} items) so you can reuse it on any day or date later.
            </p>
            <input
              type="text"
              className="template-name-input"
              placeholder="e.g., Regular Veg Menu, Festival Special"
              value={templateName}
              onChange={(e) => setTemplateName(e.target.value)}
              maxLength={60}
              required
              autoFocus
            />
            <div className="menu-confirm-actions">
              <button
                type="button"
                className="btn btn-secondary"
                onClick={() => setTemplateModalOpen(false)}
                disabled={templateSaving}
              >
                Cancel
              </button>
              <button
                type="submit"
                className="btn btn-primary"
                disabled={templateSaving || !templateName.trim()}
              >
                {templateSaving ? 'Saving...' : 'Save Template'}
              </button>
            </div>
          </form>
        </div>
      )}

      {templateUpdatePrompt && (
        <div className="menu-confirm-overlay" onClick={() => !templateSaving && setTemplateUpdatePrompt(null)}>
          <div className="menu-confirm-card" role="alertdialog" aria-modal="true" onClick={(e) => e.stopPropagation()}>
            <h3>Update saved template?</h3>
            <p>
              Do you want to make these changes in the saved template <strong>{templateUpdatePrompt.name}</strong> as well?
            </p>
            <div className="menu-confirm-actions">
              <button
                type="button"
                className="btn btn-secondary"
                onClick={() => setTemplateUpdatePrompt(null)}
                disabled={templateSaving}
              >
                No, keep template
              </button>
              <button
                type="button"
                className="btn btn-primary"
                onClick={handleConfirmUpdateTemplate}
                disabled={templateSaving}
              >
                {templateSaving ? 'Updating...' : 'Yes, update template'}
              </button>
            </div>
          </div>
        </div>
      )}

      {confirmAction && (
        <div className="menu-confirm-overlay" onClick={() => setConfirmAction(null)}>
          <div className="menu-confirm-card" role="alertdialog" aria-modal="true" onClick={(e) => e.stopPropagation()}>
            <h3>
              {confirmAction === 'apply-all'
                ? `Apply ${WEEKDAY_LABELS[selectedDay]}'s menu to all days?`
                : 'Clear all weekday menus?'}
            </h3>
            <p>
              {confirmAction === 'apply-all'
                ? `This replaces the menu items on Monday–Saturday with ${WEEKDAY_LABELS[selectedDay]}'s current menu and saves immediately.`
                : 'This removes all Breakfast, Lunch, Snacks, and Dinner items from Monday–Saturday and saves immediately.'}
            </p>
            <div className="menu-confirm-actions">
              <button type="button" className="btn btn-secondary" onClick={() => setConfirmAction(null)}>
                Cancel
              </button>
              <button
                type="button"
                className={confirmAction === 'apply-all' ? 'btn btn-primary' : 'btn btn-danger'}
                onClick={handleConfirmBulkAction}
              >
                {confirmAction === 'apply-all' ? 'Apply to All' : 'Clear All'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};

export default DefaultMenuManager;
