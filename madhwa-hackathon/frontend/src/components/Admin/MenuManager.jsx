import { api } from '../../utils/api';
import { menuApiEnabled, datedMenus } from '../../utils/menuApi';
// src/components/Admin/MenuManager.jsx
import { useCallback, useState, useEffect } from 'react';
import { doc, setDoc, getDoc, collection, getDocs, deleteDoc } from 'firebase/firestore';
import { db } from '../../firebase/config';
import { sendAdminEventNotification } from '../../utils/adminApi';
import { getLocalDateString, getNextWorkingDate, parseLocalDate, isSundayDate, resolveDefaultMenuForDate, WEEKDAY_LABELS, getWeekdayKey } from '../../utils/dateUtils';
import { Calendar, ClipboardList, Coffee, Soup, Cookie, ChefHat, History, CheckCircle2, AlertTriangle, Info, X, ChevronLeft, ChevronRight, BookmarkPlus } from 'lucide-react';
import { loadMenuTemplates, saveMenuTemplate, normalizeTemplateMeals } from '../../utils/menuTemplates';
import './MenuManager.css';

const fetchDefaultMenuDoc = async () => {
  if (menuApiEnabled) return api('/default-menus');
  let snap = await getDoc(doc(db, 'menus', 'default'));
  if (!snap.exists()) {
    snap = await getDoc(doc(db, 'defaultMenu', 'config'));
  }
  if (!snap.exists()) {
    snap = await getDoc(doc(db, 'dailyStaples', 'config'));
  }
  return snap.exists() ? snap.data() : null;
};

const formatDate = (dateStr) => {
  const date = parseLocalDate(dateStr) || new Date(dateStr);
  return date.toLocaleDateString('en-US', {
    weekday: 'long',
    month: 'short',
    day: 'numeric',
    year: 'numeric'
  });
};

const normalizeMenuItem = (item) => {
  // Existing menus may contain strings or legacy quantity fields
  if (typeof item === 'string') {
    return {
      name: item,
      available: true
    };
  }

  // Standard menu item format
  return {
    name: item.name || '',
    available: item.available !== false
  };
};

const MenuManager = ({ onTemplatesChanged } = {}) => {
  const [selectedDate, setSelectedDate] = useState('');
  const [menuItems, setMenuItems] = useState({
    breakfast: [],
    lunch: [],
    snacks: [],
    dinner: []
  });
  const [currentItem, setCurrentItem] = useState({
    breakfast: '',
    lunch: '',
    snacks: '',
    dinner: ''
  });
  const [loading, setLoading] = useState(false);
  const [message, setMessage] = useState({ type: '', text: '' });
  const [existingMenus, setExistingMenus] = useState([]);
  const [currentPage, setCurrentPage] = useState(1);
  const [templates, setTemplates] = useState([]);
  const [selectedTemplateId, setSelectedTemplateId] = useState('');
  const [activeTemplate, setActiveTemplate] = useState(null); // { id, name }
  const [templateModalOpen, setTemplateModalOpen] = useState(false);
  const [templateName, setTemplateName] = useState('');
  const [templateSaving, setTemplateSaving] = useState(false);
  const [templateUpdatePrompt, setTemplateUpdatePrompt] = useState(null); // { id, name, menu }

  useEffect(() => {
    loadMenuTemplates().then(setTemplates).catch(() => {});
  }, []);
  const MENUS_PER_PAGE = 10;

  useEffect(() => {
    // Default to the next working day (skipping Sunday holiday to Monday)
    setSelectedDate(getNextWorkingDate());

    fetchExistingMenus();
  }, []);

  const fetchExistingMenus = async () => {
    try {
      if (menuApiEnabled) {
        setExistingMenus((await datedMenus()).reverse());
        return;
      }
      const menusRef = collection(db, 'menus');
      const snapshot = await getDocs(menusRef);
      const menus = snapshot.docs
        .filter(docSnap => docSnap.id !== 'default')
        .map(docSnap => ({
          date: docSnap.id,
          ...docSnap.data()
        }));
      setExistingMenus(menus.sort((a, b) => b.date.localeCompare(a.date)));
    } catch (error) {
      console.error('Error fetching menus:', error);
    }
  };

  const showMessage = useCallback((type, text) => {
    setMessage({ type, text });
    setTimeout(() => setMessage({ type: '', text: '' }), 5000);
  }, []);

  const loadMenuForDate = useCallback(async (date) => {
    try {
      setLoading(true);
      if (menuApiEnabled) {
        const resolved = await api('/menus/' + date);
        setMenuItems(resolved.menu ?? { breakfast: [], lunch: [], snacks: [], dinner: [] });
        if (['weekday', 'legacy'].includes(resolved.source)) showMessage('info', 'Loaded the default menu. Save to create a date-specific menu.');
        return;
      }
      const menuRef = doc(db, 'menus', date);
      const menuSnap = await getDoc(menuRef);

      if (menuSnap.exists()) {
        const data = menuSnap.data();
        setMenuItems({
          breakfast: (data.breakfast || []).map(normalizeMenuItem),
          lunch: (data.lunch || []).map(normalizeMenuItem),
          snacks: (data.snacks || []).map(normalizeMenuItem),
          dinner: (data.dinner || []).map(normalizeMenuItem)
        });
        showMessage('info', `Loaded existing menu for ${formatDate(date)}`);
      } else if (isSundayDate(date)) {
        setMenuItems({
          breakfast: [],
          lunch: [],
          snacks: [],
          dinner: []
        });
      } else {
        const defaultData = await fetchDefaultMenuDoc();
        const resolved = defaultData ? resolveDefaultMenuForDate(defaultData, date) : null;
        if (resolved) {
          setMenuItems({
            breakfast: (resolved.breakfast || []).map(normalizeMenuItem),
            lunch: (resolved.lunch || []).map(normalizeMenuItem),
            snacks: (resolved.snacks || []).map(normalizeMenuItem),
            dinner: (resolved.dinner || []).map(normalizeMenuItem)
          });
          const dayKey = getWeekdayKey(date);
          const dayLabel = dayKey ? WEEKDAY_LABELS[dayKey] : 'Default';
          showMessage(
            'info',
            `Initialized ${formatDate(date)} from ${dayLabel} default menu. Edit and save to create a date-specific menu.`
          );
        } else {
          setMenuItems({
            breakfast: [],
            lunch: [],
            snacks: [],
            dinner: []
          });
          showMessage('info', `Creating new menu for ${formatDate(date)}`);
        }
      }
    } catch (error) {
      console.error('Error loading menu:', error);
      showMessage('error', 'Failed to load menu');
    } finally {
      setLoading(false);
    }
  }, [showMessage]);

  useEffect(() => {
    if (selectedDate) {
      loadMenuForDate(selectedDate);
    }
  }, [selectedDate, loadMenuForDate]);

  const handleAddItem = (mealType) => {
    const item = currentItem[mealType].trim();

    if (!item) {
      showMessage('error', 'Please enter an item name');
      return;
    }

    const exists = menuItems[mealType].some(
      menuItem =>
        menuItem.name.toLowerCase() === item.toLowerCase()
    );

    if (exists) {
      showMessage('error', 'This item already exists in the menu');
      return;
    }

    setMenuItems(prev => ({
      ...prev,
      [mealType]: [
        ...prev[mealType],
        {
          name: item,
          available: true
        }
      ]
    }));

    setCurrentItem(prev => ({
      ...prev,
      [mealType]: ''
    }));
  };

  const handleRemoveItem = (mealType, index) => {
    setMenuItems(prev => ({
      ...prev,
      [mealType]: prev[mealType].filter((_, i) => i !== index)
    }));
  };

  const handleAvailabilityChange = (mealType, index) => {
    setMenuItems(prev => ({
      ...prev,
      [mealType]: prev[mealType].map((item, i) =>
        i === index
          ? {
              ...item,
              available: !item.available
            }
          : item
      )
    }));
  };

  const normalizeName = (name) => (name || '').trim().toLowerCase();

  const itemsAreEqual = (a, b) => (
    normalizeName(a?.name) === normalizeName(b?.name) &&
    a?.available === b?.available
  );

  const handleSaveMenu = async () => {
    if (!selectedDate) {
      showMessage('error', 'Please select a date');
      return;
    }

    if (isSundayDate(selectedDate)) {
      showMessage('error', 'Sunday is a weekly holiday (Holiday – No Meals).');
      return;
    }

    const totalItems = getTotalItems();

    if (totalItems === 0) {
      showMessage('error', 'Please add at least one menu item');
      return;
    }

    try {
      setLoading(true);

      const menuRef = menuApiEnabled ? null : doc(db, 'menus', selectedDate);
      let existingMenu;
      if (menuApiEnabled) {
        const resolved = await api('/menus/' + selectedDate);
        existingMenu = resolved.source === 'dated' ? resolved.menu : {};
      } else {
        existingMenu = (await getDoc(menuRef)).data() ?? {};
      }

      const nextMenu = {
        breakfast: menuItems.breakfast,
        lunch: menuItems.lunch,
        snacks: menuItems.snacks,
        dinner: menuItems.dinner
      };

      // Detect whether the menu content actually changed.
      const menuChanged = ['breakfast', 'lunch', 'snacks', 'dinner'].some(
        mealType => {
          const oldItems = (existingMenu[mealType] || []).map(normalizeMenuItem);
          const newItems = nextMenu[mealType];

          if (oldItems.length !== newItems.length) return true;

          return oldItems.some((oldItem, index) =>
            !itemsAreEqual(oldItem, newItems[index])
          );
        }
      );

      if (!menuChanged) {
        showMessage('info', 'No changes detected. Nothing was updated.');
        return;
      }

      if (menuApiEnabled) {
        await api('/menus/' + selectedDate, { method: 'PUT', body: nextMenu, timeout: 60000 });
      } else await setDoc(menuRef, {
        ...nextMenu,
        date: selectedDate,
        createdAt:
          existingMenu.createdAt || new Date().toLocaleString('en-CA'),
        updatedAt: new Date().toLocaleString('en-CA')
      });

      showMessage(
        'success',
        `Menu saved successfully for ${formatDate(selectedDate)}!`
      );

      if (activeTemplate && templates.some((t) => t.id === activeTemplate.id)) {
        setTemplateUpdatePrompt({
          id: activeTemplate.id,
          name: activeTemplate.name,
          menu: nextMenu
        });
      }

      if (!menuApiEnabled) sendAdminEventNotification({
        type: 'menu_published',
        date: selectedDate,
        dateLabel: formatDate(selectedDate)
      }).catch((err) => {
        console.warn('Menu published push skipped:', err?.message || err);
      });

      await fetchExistingMenus();
    } catch (error) {
      console.error('Error saving menu:', error);
      showMessage('error', 'Failed to save menu. Please try again.');
    } finally {
      setLoading(false);
    }
  };

  const handleDeleteMenu = async (date) => {
    if (!window.confirm(`Are you sure you want to delete the menu for ${formatDate(date)}?`)) {
      return;
    }

    try {
      const menuRef = doc(db, 'menus', date);
      if (menuApiEnabled) await api('/menus/' + date, { method: 'DELETE', timeout: 60000 });
      else await deleteDoc(menuRef);

      showMessage('success', 'Menu deleted successfully');
      if (!menuApiEnabled) sendAdminEventNotification({
        type: 'menu_deleted',
        date,
        dateLabel: formatDate(date)
      }).catch((err) => {
        console.warn('Menu deleted push skipped:', err?.message || err);
      });
      fetchExistingMenus();

      if (date === selectedDate) {
        await loadMenuForDate(date);
      }
    } catch (error) {
      console.error('Error deleting menu:', error);
      showMessage('error', 'Failed to delete menu');
    }
  };

  const handleLoadDefaultMenu = async () => {
    if (isSundayDate(selectedDate)) {
      showMessage('error', 'Sunday is a weekly holiday (Holiday – No Meals).');
      return;
    }

    try {
      setLoading(true);
      const data = await fetchDefaultMenuDoc();

      if (data) {
        const resolved = resolveDefaultMenuForDate(data, selectedDate);
        if (resolved) {
          setMenuItems({
            breakfast: (resolved.breakfast || []).map(normalizeMenuItem),
            lunch: (resolved.lunch || []).map(normalizeMenuItem),
            snacks: (resolved.snacks || []).map(normalizeMenuItem),
            dinner: (resolved.dinner || []).map(normalizeMenuItem)
          });
          const dayKey = getWeekdayKey(selectedDate);
          const dayLabel = dayKey ? WEEKDAY_LABELS[dayKey] : 'Default';
          showMessage('success', `Loaded ${dayLabel} Default Menu from Firestore!`);
        } else {
          showMessage('error', 'No Default Menu configured for this weekday yet.');
        }
      } else {
        showMessage('error', 'No Default Menu configured in Firestore yet.');
      }
    } catch (error) {
      console.error('Error loading default menu:', error);
      showMessage('error', 'Failed to load Default Menu');
    } finally {
      setLoading(false);
    }
  };

  const handleSaveAsTemplate = async (e) => {
    e.preventDefault();
    if (templateSaving) return;
    const trimmed = templateName.trim();
    if (!trimmed) return;
    try {
      setTemplateSaving(true);
      const next = await saveMenuTemplate({ name: trimmed, menu: menuItems });
      const savedEntry = next.find((t) => String(t.name || '').toLowerCase() === trimmed.toLowerCase());
      setTemplates(next);
      onTemplatesChanged?.(next);
      if (savedEntry) {
        setActiveTemplate({ id: savedEntry.id, name: savedEntry.name });
        setSelectedTemplateId(savedEntry.id);
      }
      showMessage('success', `Saved menu template "${trimmed}".`);
      setTemplateName('');
      setTemplateModalOpen(false);
    } catch (err) {
      showMessage('error', err.message || 'Failed to save template.');
    } finally {
      setTemplateSaving(false);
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
      onTemplatesChanged?.(next);
      showMessage('success', `Updated saved template "${templateUpdatePrompt.name}"!`);
      setTemplateUpdatePrompt(null);
    } catch (err) {
      showMessage('error', err.message || 'Failed to update saved template.');
    } finally {
      setTemplateSaving(false);
    }
  };

  const getTotalItems = () => {
    return menuItems.breakfast.length + menuItems.lunch.length + menuItems.snacks.length + menuItems.dinner.length;
  };
  // Pagination calculations
const totalPages = Math.ceil(existingMenus.length / MENUS_PER_PAGE);
const paginatedMenus = existingMenus.slice(
  (currentPage - 1) * MENUS_PER_PAGE,
  currentPage * MENUS_PER_PAGE
);

const goToNextPage = () => {
  if (currentPage < totalPages) setCurrentPage(currentPage + 1);
};

const goToPreviousPage = () => {
  if (currentPage > 1) setCurrentPage(currentPage - 1);
};


  return (
    <div className="menu-manager">
      {message.text && (
        <div className={`message ${message.type}`}>
          {message.type === 'success' && <CheckCircle2 size={16} className="inline-icon" />}
          {message.type === 'error' && <AlertTriangle size={16} className="inline-icon" />}
          {message.type === 'info' && <Info size={16} className="inline-icon" />}
          {message.text}
        </div>
      )}

      <div className="menu-editor">
        <div className="editor-header">
          <div className="date-selector">
            <label><Calendar size={16} className="inline-icon" />Select Date</label>
            <input
              type="date"
              value={selectedDate}
              onChange={(e) => setSelectedDate(e.target.value)}
              min={getLocalDateString()}
            />
            <span className="selected-date-display">
              {selectedDate && formatDate(selectedDate)}
            </span>
          </div>

          <div className="menu-stats" style={{ display: 'flex', alignItems: 'center', gap: '10px', flexWrap: 'wrap' }}>
            {templates.length > 0 && (
              <select
                aria-label="Load saved menu template"
                value={selectedTemplateId}
                onChange={(e) => {
                  const id = e.target.value;
                  setSelectedTemplateId(id);
                  if (!id) {
                    setActiveTemplate(null);
                    return;
                  }
                  const tpl = templates.find((t) => t.id === id);
                  if (!tpl) return;
                  setMenuItems(normalizeTemplateMeals(tpl));
                  setActiveTemplate({ id: tpl.id, name: tpl.name });
                  showMessage('info', `Loaded saved template "${tpl.name}". Click Save Menu to apply to ${formatDate(selectedDate)}.`);
                }}
                style={{
                  height: '36px',
                  padding: '0 10px',
                  borderRadius: '8px',
                  border: '1.5px solid #64748b',
                  background: '#ffffff',
                  font: 'inherit',
                  fontSize: '13px',
                  fontWeight: 600,
                  color: '#0f172a'
                }}
              >
                <option value="">Load Saved Template...</option>
                {templates.map((tpl) => (
                  <option key={tpl.id} value={tpl.id}>{tpl.name}</option>
                ))}
              </select>
            )}
            <button
              type="button"
              className="btn btn-secondary btn-sm"
              disabled={getTotalItems() === 0}
              onClick={() => {
                setTemplateName('');
                setTemplateModalOpen(true);
              }}
              title="Save the current menu as a reusable template"
            >
              <BookmarkPlus size={16} className="inline-icon" />Save Template
            </button>
            <button
              type="button"
              className="btn btn-secondary btn-sm"
              onClick={handleLoadDefaultMenu}
              title="Populate items from Default Menu stored in Firestore"
            >
              <ClipboardList size={16} className="inline-icon" />Load Default Menu
            </button>
            <div className="stat-box">
              <span className="stat-label">Total Items</span>
              <span className="stat-value">{getTotalItems()}</span>
            </div>
          </div>
        </div>

        <div className="meals-editor">
          {/* Breakfast Section */}
          <div className="meal-section">
            <div className="meal-section-header">
              <h3><Coffee size={18} className="inline-icon" />Breakfast</h3>
              <span className="item-count">{menuItems.breakfast.length} items</span>
            </div>

            <div className="add-item-form">
              <input
                type="text"
                placeholder="Add breakfast item (e.g., Idli, Sambar)"
                value={currentItem.breakfast}
                onChange={(e) => setCurrentItem(prev => ({ ...prev, breakfast: e.target.value }))}
                onKeyPress={(e) => e.key === 'Enter' && handleAddItem('breakfast')}
              />
              <button
                className="btn btn-primary"
                onClick={() => handleAddItem('breakfast')}
              >
                Add
              </button>
            </div>

            <div className="items-list">
              {menuItems.breakfast.length === 0 ? (
                <p className="empty-list">No breakfast items added yet</p>
              ) : (
                menuItems.breakfast.map((item, index) => (
                  <div key={index} className="item-tag menu-item-row">

                    <span className="menu-item-name">
                      {item.name}
                    </span>

                    <div className="menu-item-controls">

                      <label className="availability-toggle">
                        <input
                          type="checkbox"
                          checked={item.available}
                          onChange={() =>
                            handleAvailabilityChange('breakfast', index)
                          }
                        />
                        <span className="toggle-slider"></span>
                      </label>

                      <span className="availability-text">
                        {item.available ? 'Available' : 'Unavailable'}
                      </span>

                      <button
                        className="remove-btn"
                        onClick={() =>
                          handleRemoveItem('breakfast', index)
                        }
                      >
                        <X size={14} style={{ verticalAlign: 'middle' }} aria-label="Remove item" />
                      </button>

                    </div>
                  </div>
                ))
              )}
            </div>
          </div>

          {/* Lunch Section */}
          <div className="meal-section">
            <div className="meal-section-header">
              <h3><Soup size={18} className="inline-icon" />Lunch</h3>
              <span className="item-count">{menuItems.lunch.length} items</span>
            </div>

            <div className="add-item-form">
              <input
                type="text"
                placeholder="Add lunch item (e.g., Rice, Dal, Sabzi)"
                value={currentItem.lunch}
                onChange={(e) => setCurrentItem(prev => ({ ...prev, lunch: e.target.value }))}
                onKeyPress={(e) => e.key === 'Enter' && handleAddItem('lunch')}
              />
              <button
                className="btn btn-primary"
                onClick={() => handleAddItem('lunch')}
              >
                Add
              </button>
            </div>

            <div className="items-list">
              {menuItems.lunch.length === 0 ? (
                <p className="empty-list">No lunch items added yet</p>
              ) : (
                menuItems.lunch.map((item, index) => (
                  <div key={index} className="item-tag menu-item-row">

                    <span className="menu-item-name">
                      {item.name}
                    </span>

                    <div className="menu-item-controls">

                      <label className="availability-toggle">
                        <input
                          type="checkbox"
                          checked={item.available}
                          onChange={() =>
                            handleAvailabilityChange('lunch', index)
                          }
                        />
                        <span className="toggle-slider"></span>
                      </label>

                      <span className="availability-text">
                        {item.available ? 'Available' : 'Unavailable'}
                      </span>

                      <button
                        className="remove-btn"
                        onClick={() =>
                          handleRemoveItem('lunch', index)
                        }
                      >
                        <X size={14} style={{ verticalAlign: 'middle' }} aria-label="Remove item" />
                      </button>

                    </div>
                  </div>
                ))
              )}
            </div>
          </div>

          {/* Snacks Section */}
          <div className="meal-section">
            <div className="meal-section-header">
              <h3><Cookie size={18} className="inline-icon" />Snacks</h3>
              <span className="item-count">{menuItems.snacks.length} items</span>
            </div>

            <div className="add-item-form">
              <input
                type="text"
                placeholder="Add snacks item (e.g., Tea, Biscuits)"
                value={currentItem.snacks}
                onChange={(e) => setCurrentItem(prev => ({ ...prev, snacks: e.target.value }))}
                onKeyPress={(e) => e.key === 'Enter' && handleAddItem('snacks')}
              />
              <button
                className="btn btn-primary"
                onClick={() => handleAddItem('snacks')}
              >
                Add
              </button>
            </div>

            <div className="items-list">
              {menuItems.snacks.length === 0 ? (
                <p className="empty-list">No snacks items added yet</p>
              ) : (
                menuItems.snacks.map((item, index) => (
                  <div key={index} className="item-tag menu-item-row">

                    <span className="menu-item-name">
                      {item.name}
                    </span>

                    <div className="menu-item-controls">

                      <label className="availability-toggle">
                        <input
                          type="checkbox"
                          checked={item.available}
                          onChange={() =>
                            handleAvailabilityChange('snacks', index)
                          }
                        />
                        <span className="toggle-slider"></span>
                      </label>

                      <span className="availability-text">
                        {item.available ? 'Available' : 'Unavailable'}
                      </span>

                      <button
                        className="remove-btn"
                        onClick={() =>
                          handleRemoveItem('snacks', index)
                        }
                      >
                        <X size={14} style={{ verticalAlign: 'middle' }} aria-label="Remove item" />
                      </button>

                    </div>
                  </div>
                ))
              )}
            </div>
          </div>

          {/* Dinner Section */}
          <div className="meal-section">
            <div className="meal-section-header">
              <h3><ChefHat size={18} className="inline-icon" />Dinner</h3>
              <span className="item-count">{menuItems.dinner.length} items</span>
            </div>

            <div className="add-item-form">
              <input
                type="text"
                placeholder="Add dinner item (e.g., Roti, Curry)"
                value={currentItem.dinner}
                onChange={(e) => setCurrentItem(prev => ({ ...prev, dinner: e.target.value }))}
                onKeyPress={(e) => e.key === 'Enter' && handleAddItem('dinner')}
              />
              <button
                className="btn btn-primary"
                onClick={() => handleAddItem('dinner')}
              >
                Add
              </button>
            </div>

            <div className="items-list">
              {menuItems.dinner.length === 0 ? (
                <p className="empty-list">No dinner items added yet</p>
              ) : (
                menuItems.dinner.map((item, index) => (
                  <div key={index} className="item-tag menu-item-row">

                    <span className="menu-item-name">
                      {item.name}
                    </span>

                    <div className="menu-item-controls">

                      <label className="availability-toggle">
                        <input
                          type="checkbox"
                          checked={item.available}
                          onChange={() =>
                            handleAvailabilityChange('dinner', index)
                          }
                        />
                        <span className="toggle-slider"></span>
                      </label>

                      <span className="availability-text">
                        {item.available ? 'Available' : 'Unavailable'}
                      </span>

                      <button
                        className="remove-btn"
                        onClick={() =>
                          handleRemoveItem('dinner', index)
                        }
                      >
                        <X size={14} style={{ verticalAlign: 'middle' }} aria-label="Remove item" />
                      </button>

                    </div>
                  </div>
                ))
              )}
            </div>
          </div>
        </div>

        <div className="save-section">
          <button
            className="btn btn-primary btn-large"
            onClick={handleSaveMenu}
            disabled={loading || getTotalItems() === 0}
          >
            {loading ? 'Saving...' : 'Save Menu'}
          </button>
        </div>
      </div>

      {/* Existing Menus List */}
      <div className="existing-menus">
        <h3><History size={18} className="inline-icon" />Existing Menus</h3>
        {existingMenus.length === 0 ? (
          <p className="empty-state">No menus created yet</p>
        ) : (
          <div className="menus-list">
            {paginatedMenus.map(menu => (
              <div key={menu.date} className="menu-card-small">
                <div className="menu-card-header">
                  <h4>{formatDate(menu.date)}</h4>
                  {/* <span className="menu-date-code">{menu.date}</span> */}
                </div>
                <div className="menu-summary">
                  <span title="Breakfast"><Coffee size={14} className="inline-icon" />{menu.breakfast?.length || 0}</span>
                  <span title="Lunch"><Soup size={14} className="inline-icon" />{menu.lunch?.length || 0}</span>
                  <span title="Snacks"><Cookie size={14} className="inline-icon" />{menu.snacks?.length || 0}</span>
                  <span title="Dinner"><ChefHat size={14} className="inline-icon" />{menu.dinner?.length || 0}</span>
                </div>
                <div className="menu-actions">
                  <button
                    className="btn btn-secondary btn-sm"
                    onClick={() => setSelectedDate(menu.date)}
                  >
                    Edit
                  </button>
                  <button
                    className="btn btn-secondary btn-sm delete-btn"
                    onClick={() => handleDeleteMenu(menu.date)}
                  >
                    Delete
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}
        {/* Pagination controls */}
        {totalPages > 1 && (
          <div className="pagination-controls">
            <button
              className="btn btn-secondary btn-sm"
              onClick={goToPreviousPage}
              disabled={currentPage === 1}
            >
              <ChevronLeft size={16} className="inline-icon" />Previous
            </button>
            <span className="pagination-info">
              Page {currentPage} of {totalPages}
            </span>
            <button
              className="btn btn-secondary btn-sm"
              onClick={goToNextPage}
              disabled={currentPage === totalPages}
            >
              Next<ChevronRight size={16} className="inline-icon trailing" />
            </button>
          </div>
        )}
      </div>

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
              Save the current menu ({getTotalItems()} items) so you can reuse it on any day or date later.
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
    </div>
  );
};

export default MenuManager;