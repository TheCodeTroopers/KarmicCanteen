// src/components/Admin/ReportsDashboard.jsx
import { useState, useEffect, useMemo } from 'react';
import { collection, getDocs, doc, getDoc, setDoc } from 'firebase/firestore';
import { db } from '../../firebase/config';
import { api, apiEnabled } from '../../utils/api';
import { getLocalDateString, resolveDefaultMenuForDate } from '../../utils/dateUtils';
import {
  isCancelledSelection,
  isMealSelected,
  normalizeMealItemsForSelection
} from '../../utils/mealSelectionUtils';
import { Calendar, RefreshCw, Download, BarChart3, Coffee, Soup, Cookie, ChefHat, ClipboardList, Users, History, Check, X, CheckCircle2, AlertTriangle, ChevronLeft, ChevronRight } from 'lucide-react';
import './ReportsDashboard.css';

const MEAL_SECTIONS = [
  { key: 'breakfast', label: 'Breakfast', Icon: Coffee },
  { key: 'lunch', label: 'Lunch', Icon: Soup },
  { key: 'snacks', label: 'Snacks', Icon: Cookie },
  { key: 'dinner', label: 'Dinner', Icon: ChefHat }
];

const itemName = (item) => (typeof item === 'object' && item !== null ? item.name : item);

// Tallies how many orders each item has, per meal, most ordered first.
// - New orders are yes/no per meal: an employee who wants breakfast gets every
//   breakfast item on the menu, so each menu item counts that order.
// - Older orders list item names: each listed item counts once.
// Names differing only by case or surrounding spaces count as one item.
const countItemsByMeal = (participants, menu) => {
  const list = Array.isArray(participants) ? participants : [];
  const result = {};

  MEAL_SECTIONS.forEach(({ key }) => {
    const tally = new Map();
    const add = (rawName, amount) => {
      if (typeof rawName !== 'string' || amount <= 0) return;
      const name = rawName.trim();
      if (!name) return;
      const id = name.toLowerCase();
      const entry = tally.get(id) || { name, count: 0 };
      entry.count += amount;
      tally.set(id, entry);
    };

    let mealOptIns = 0;
    list.forEach((participant) => {
      const value = participant?.[key];
      if (Array.isArray(value)) {
        value.forEach((item) => add(itemName(item), 1));
      } else if (value === true) {
        mealOptIns += 1;
      }
    });

    normalizeMealItemsForSelection(menu?.[key])
      .filter((item) => item.available)
      .forEach((item) => add(item.name, mealOptIns));

    result[key] = [...tally.values()].sort(
      (a, b) => b.count - a.count || a.name.localeCompare(b.name)
    );
  });

  return result;
};

// Reports hold true/false per meal; older ones hold item arrays.
const hasOrdered = (meal) => isMealSelected(meal);

// CSV cell for one meal: Yes/No for new orders, item names for older ones.
const mealCsvValue = (meal) => {
  if (Array.isArray(meal)) return meal.length > 0 ? meal.map(itemName).join('; ') : 'No';
  return meal === true ? 'Yes' : 'No';
};

const csvCell = (value) => `"${String(value ?? '').replace(/"/g, '""')}"`;

// Weekly default menu, trying the locations DefaultMenuManager writes to.
const loadDefaultMenuDoc = async () => {
  for (const [col, id] of [['menus', 'default'], ['defaultMenu', 'config'], ['dailyStaples', 'config']]) {
    try {
      const snap = await getDoc(doc(db, col, id));
      if (snap.exists()) return snap.data();
    } catch (err) {
      console.warn(`Could not read ${col}/${id}:`, err);
    }
  }
  return null;
};

const backend = apiEnabled('REPORTS');

async function recentReports(signal) {
  let after;
  let recent = [];
  do {
    const page = await api('/reports?limit=100' + (after ? '&after=' + encodeURIComponent(after) : ''), { signal });
    recent = recent.concat(page.reports).slice(-5);
    if (page.nextAfter && page.nextAfter <= (after || '')) throw new Error('Invalid report cursor.');
    after = page.nextAfter;
  } while (after);
  return recent.reverse();
}

const ReportsDashboard = () => {
  const [selectedDate, setSelectedDate] = useState('');
  const [report, setReport] = useState(null);
  const [loading, setLoading] = useState(false);
  const [message, setMessage] = useState({ type: '', text: '' });
  const [allReports, setAllReports] = useState([]);
  const [currentPage, setCurrentPage] = useState(1);
  const PARTICIPANTS_PER_PAGE = 20;
  const [menu, setMenu] = useState(null);
  const [isDefaultMenu, setIsDefaultMenu] = useState(false);
  const itemCounts = useMemo(() => report?.itemCounts ?? countItemsByMeal(report?.participants, menu), [report, menu]);

  useEffect(() => {
    // Set tomorrow as default (since employees select for tomorrow)
    const tomorrow = new Date();
    tomorrow.setDate(tomorrow.getDate() + 1);
   setSelectedDate(getLocalDateString(tomorrow));
    const controller = new AbortController();
    fetchAllReports(controller.signal);
    return () => controller.abort();
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    const loadReportForDate = async (date) => {
      if (!date) {
        setReport(null);
        setMenu(null);
        setLoading(false);
        return;
      }

      try {
        setLoading(true);

        // Reset current data while loading
        setReport(null);
        setMenu(null);
        setIsDefaultMenu(false);

        if (backend) {
          const [saved, resolved] = await Promise.all([
            api('/reports/' + date, { signal }).catch(error => {
              if (error.status === 404 && error.code === 'not-found') return null;
              throw error;
            }),
            api('/menus/' + date, { signal })
          ]);
          if (signal.aborted) return;
          setReport(saved);
          setMenu(resolved.menu);
          setIsDefaultMenu(['weekday', 'legacy'].includes(resolved.source));
          return;
        }

        // Load report if it exists
        const reportRef = doc(db, 'reports', date);
        const reportSnap = await getDoc(reportRef);
        if (signal.aborted) return;

        if (reportSnap.exists()) {
          setReport(reportSnap.data());
        }

        // Menu for the day: the date's own menu, else the weekly default
        try {
          const menuRef = doc(db, 'menus', date);
          const menuSnap = await getDoc(menuRef);
          if (signal.aborted) return;
          if (menuSnap.exists()) {
            setMenu(menuSnap.data());
          } else {
            const defaultMenu = resolveDefaultMenuForDate(await loadDefaultMenuDoc(), date);
            if (!signal.aborted && defaultMenu) {
              setMenu(defaultMenu);
              setIsDefaultMenu(true);
            }
          }
        } catch (menuError) {
          console.log('No menu found for date', date, menuError);
          // Continue without menu data
        }
      } catch (error) {
        if (signal.aborted) return;
        console.error('Error loading report:', error);
        showMessage('error', 'Failed to load report');
      } finally {
        if (!signal.aborted) setLoading(false);
      }
    };

    setCurrentPage(1);
    loadReportForDate(selectedDate);
    return () => controller.abort();
  }, [selectedDate]);

  const fetchAllReports = async (signal) => {
    try {
      if (backend) {
        const recent = await recentReports(signal);
        if (!signal?.aborted) setAllReports(recent);
        return;
      }
      const reportsRef = collection(db, 'reports');
      const snapshot = await getDocs(reportsRef);
      const reports = snapshot.docs.map(doc => ({
        date: doc.id,
        ...doc.data()
      }));
      setAllReports(reports.sort((a, b) => b.date.localeCompare(a.date)));
    } catch (error) {
      if (!signal?.aborted) console.error('Error fetching reports:', error);
    }
  };

  const generateReport = async () => {
    if (!selectedDate) {
      showMessage('error', 'Please select a date');
      return;
    }

    try {
      setLoading(true);
      
      if (backend) {
        const saved = await api('/reports/' + selectedDate + '/generate', { method: 'POST', timeout: 60000 });
        setReport(saved);
        setCurrentPage(1);
        showMessage('success', saved.hasData ? 'Report generated successfully!' : 'No meal selections found for this date.');
        fetchAllReports();
        return;
      }

      // Initialize counts and participants
      const counts = { breakfast: 0, lunch: 0, snacks: 0, dinner: 0 };
      const participants = [];
      let hasSelections = false;

      // Employee names for the participant list (best effort)
      const namesByUid = {};
      try {
        const usersSnap = await getDocs(collection(db, 'users'));
        usersSnap.forEach((userDoc) => {
          const u = userDoc.data();
          namesByUid[userDoc.id] = u.name || u.fullName || u.displayName || '';
        });
      } catch (error) {
        console.log('Could not load employee names:', error);
      }

      // Try to fetch meal selections if they exist
      try {
        const selectionsRef = collection(db, 'mealSelections', selectedDate, 'users');
        const snapshot = await getDocs(selectionsRef);

        if (!snapshot.empty) {
          hasSelections = true;
          snapshot.forEach(selectionDoc => {
             const data = selectionDoc.data();

             // Cancelled bookings are not counted
             if (isCancelledSelection(data)) return;

             // New orders are true/false per meal; older ones list item names
             const meals = {};
             MEAL_SECTIONS.forEach(({ key }) => {
               meals[key] = Array.isArray(data[key]) ? data[key] : data[key] === true;
             });

             // Skip documents with no meals (e.g. a day cleared in the weekly view)
             if (!MEAL_SECTIONS.some(({ key }) => isMealSelected(meals[key]))) return;

             MEAL_SECTIONS.forEach(({ key }) => {
               if (isMealSelected(meals[key])) counts[key]++;
             });

             participants.push({
               email: data.email || 'Unknown',
               name: namesByUid[selectionDoc.id] || '',
               ...meals
             });
           });
        }
      } catch (error) {
        console.log('Error fetching meal selections:', error);
        // Continue with empty report
      }

      const reportData = {
        ...counts,
        totalParticipants: participants.length,
        // Add timestamp for when the report was generated
        generatedAt: new Date().toLocaleString('en-CA'),
        participants,
        hasData: hasSelections
      };

      // Save report
      const reportRef = doc(db, 'reports', selectedDate);
      await setDoc(reportRef, reportData);

      setReport(reportData);
      setCurrentPage(1);
      showMessage('success', hasSelections ? 'Report generated successfully!' : 'No meal selections found for this date.');
      fetchAllReports();
    } catch (error) {
      console.error('Error generating report:', error);
      showMessage('error', 'Failed to generate report');
    } finally {
      setLoading(false);
    }
  };

  const exportToCSV = () => {
    if (!report) return;

    const csvRows = [];
    csvRows.push(['Name', 'Email', ...MEAL_SECTIONS.map(({ label }) => label)]);

    // Count selections while adding participant rows
    const mealCounts = { breakfast: 0, lunch: 0, snacks: 0, dinner: 0 };
    report.participants?.forEach(p => {
      csvRows.push([
        csvCell(p.name || ''),
        csvCell(p.email),
        ...MEAL_SECTIONS.map(({ key }) => csvCell(mealCsvValue(p[key])))
      ]);
      MEAL_SECTIONS.forEach(({ key }) => {
        if (hasOrdered(p[key])) mealCounts[key]++;
      });
    });

    // Add empty row for separation
    csvRows.push([]);

    // Add summary section
    csvRows.push(['SUMMARY']);
    csvRows.push(['Total employees', report.totalParticipants || 0]);
    MEAL_SECTIONS.forEach(({ key, label }) => {
      csvRows.push([`${label} Count`, mealCounts[key]]);
    });
    csvRows.push(['Total Meals', Object.values(mealCounts).reduce((a, b) => a + b, 0)]);

    // Add item-wise order counts
    csvRows.push([]);
    csvRows.push(['ITEM-WISE ORDERS']);
    csvRows.push(['Meal', 'Item', 'Orders']);
    MEAL_SECTIONS.forEach(({ key, label }) => {
      itemCounts[key].forEach(({ name, count }) => {
        csvRows.push([label, csvCell(name), count]);
      });
    });

    const csvContent = csvRows.map(row => row.join(',')).join('\n');
    const blob = new Blob([csvContent], { type: 'text/csv' });
    const url = window.URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `meal-report-${selectedDate}.csv`;
    a.click();
    window.URL.revokeObjectURL(url);
  };

  const showMessage = (type, text) => {
    setMessage({ type, text });
    setTimeout(() => setMessage({ type: '', text: '' }), 5000);
  };

  const formatDate = (dateStr) => {
    const date = new Date(dateStr);
    return date.toLocaleDateString('en-US', { 
      weekday: 'long', 
      month: 'short', 
      day: 'numeric',
      year: 'numeric'
    });
  };

  // Older reports have no dinner count
  const mealTotal = (r) =>
    MEAL_SECTIONS.reduce((sum, { key }) => sum + (Number(r?.[key]) || 0), 0);

  const getTotal = () => (report ? mealTotal(report) : 0);
  // Pagination calculations for participants table
const totalParticipantPages = report?.participants 
  ? Math.ceil(report.participants.length / PARTICIPANTS_PER_PAGE) 
  : 0;

const paginatedParticipants = report?.participants
  ? report.participants.slice(
      (currentPage - 1) * PARTICIPANTS_PER_PAGE,
      currentPage * PARTICIPANTS_PER_PAGE
    )
  : [];

const goToNextPage = () => {
  if (currentPage < totalParticipantPages) setCurrentPage(currentPage + 1);
};

const goToPreviousPage = () => {
  if (currentPage > 1) setCurrentPage(currentPage - 1);
};

  return (
    <div className="reports-dashboard">
      {message.text && (
        <div className={`message ${message.type}`}>
          {message.type === 'success' && <CheckCircle2 size={16} className="inline-icon" />}
          {message.type === 'error' && <AlertTriangle size={16} className="inline-icon" />}
          {message.text}
        </div>
      )}

      <div className="report-controls">
        <div className="date-selector">
          <label><Calendar size={16} className="inline-icon" />Select Date</label>
          <input
            type="date"
            disabled={backend && loading}
            value={selectedDate}
            onChange={(e) => setSelectedDate(e.target.value)}
          />
          <span className="selected-date-display">
            {selectedDate && formatDate(selectedDate)}
          </span>
        </div>

        <div className="control-buttons">
          <button
            className="btn btn-primary"
            onClick={generateReport}
            disabled={loading || !selectedDate}
          >
            {loading ? 'Generating...' : <><RefreshCw size={16} className="inline-icon" />Generate Report</>}
          </button>
          
          {report && (
            <button
              className="btn btn-secondary"
              onClick={exportToCSV}
            >
              <Download size={16} className="inline-icon" />Export CSV
            </button>
          )}
        </div>
      </div>

      {loading && !report ? (
        <div className="loading-state">
          <div className="spinner"></div>
          <p>Loading report...</p>
        </div>
      ) : !report ? (
        <div className="no-report">
          <div className="empty-state">
            <span className="empty-icon"><BarChart3 size={56} /></span>
            <h3>No Report Available</h3>
            <p>Generate a report to see meal selection statistics for {formatDate(selectedDate)}</p>
            <p className="small-text">Click "Generate Report" above to create one</p>
          </div>
        </div>
      ) : (
        <>
          <div className="stats-grid">
            <div className="stat-card breakfast">
              <div className="stat-icon"><Coffee size={36} /></div>
              <div className="stat-content">
                <h4>Breakfast</h4>
                <p className="stat-number">{report.breakfast}</p>
                <span className="stat-label">employees</span>
              </div>
            </div>

            <div className="stat-card lunch">
              <div className="stat-icon"><Soup size={36} /></div>
              <div className="stat-content">
                <h4>Lunch</h4>
                <p className="stat-number">{report.lunch}</p>
                <span className="stat-label">employees</span>
              </div>
            </div>

            <div className="stat-card snacks">
              <div className="stat-icon"><Cookie size={36} /></div>
              <div className="stat-content">
                <h4>Snacks</h4>
                <p className="stat-number">{report.snacks}</p>
                <span className="stat-label">employees</span>
              </div>
            </div>

            <div className="stat-card dinner">
              <div className="stat-icon"><ChefHat size={36} /></div>
              <div className="stat-content">
                <h4>Dinner</h4>
                <p className="stat-number">{Number(report.dinner) || 0}</p>
                <span className="stat-label">employees</span>
              </div>
            </div>

            <div className="stat-card total">
              <div className="stat-icon"><BarChart3 size={36} /></div>
              <div className="stat-content">
                <h4>Total Meals</h4>
                <p className="stat-number">{getTotal()}</p>
                <span className="stat-label">across all categories</span>
              </div>
            </div>
          </div>

          <div className="menu-reference">
            <h3><ClipboardList size={18} className="inline-icon" />Item-wise Orders</h3>
            <div className="menu-items-display">
              {MEAL_SECTIONS.map((meal) => (
                <div className="menu-column" key={meal.key}>
                  <h4><meal.Icon size={16} className="inline-icon" />{meal.label}</h4>
                  <ul>
                    {itemCounts[meal.key].length > 0 ? (
                      itemCounts[meal.key].map(({ name, count }) => (
                        <li className="item-count-row" key={name}>
                          <span>{name}</span>
                          <strong>{count} {count === 1 ? 'order' : 'orders'}</strong>
                        </li>
                      ))
                    ) : (
                      <li>No orders</li>
                    )}
                  </ul>
                </div>
              ))}
            </div>
          </div>

          {menu && (
            <div className="menu-reference">
              <h3>
                <ClipboardList size={18} className="inline-icon" />
                Menu for this day{isDefaultMenu ? ' (weekly default)' : ''}
              </h3>
              <div className="menu-items-display">
                {MEAL_SECTIONS.map((meal) => (
                  <div className="menu-column" key={meal.key}>
                    <h4><meal.Icon size={16} className="inline-icon" />{meal.label}</h4>
                    <ul>
                      {Array.isArray(menu[meal.key]) && menu[meal.key].length > 0
                        ? menu[meal.key].map((item, i) => <li key={i}>{itemName(item)}</li>)
                        : <li>No items</li>}
                    </ul>
                  </div>
                ))}
              </div>
            </div>
          )}

          {report.participants && report.participants.length > 0 && (
            <div className="participants-table">
              <h3><Users size={18} className="inline-icon" />Participant Details ({report.totalParticipants})</h3>
              <div className="table-wrapper">
                <table>
                  <thead>
                    <tr>
                      <th>#</th>
                      <th>Employee</th>
                      {MEAL_SECTIONS.map((meal) => (
                        <th key={meal.key}><meal.Icon size={14} className="inline-icon" />{meal.label}</th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {paginatedParticipants.map((p, index) => (
                      <tr key={index}>
                        <td>{(currentPage - 1) * PARTICIPANTS_PER_PAGE + index + 1}</td>
                        <td>
                          {p.name ? <><strong>{p.name}</strong><br /><small>{p.email}</small></> : p.email}
                        </td>
                        {MEAL_SECTIONS.map(({ key }) => (
                          <td key={key}>
                            <span className={`badge ${hasOrdered(p[key]) ? 'yes' : 'no'}`}>
                              {hasOrdered(p[key]) ? <Check size={14} style={{ verticalAlign: '-0.15em' }} aria-label="Yes" /> : <X size={14} style={{ verticalAlign: '-0.15em' }} aria-label="No" />}
                            </span>
                          </td>
                        ))}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              {totalParticipantPages > 1 && (
      <div className="pagination-controls">
        <button
          className="btn btn-secondary btn-sm"
          onClick={goToPreviousPage}
          disabled={currentPage === 1}
        >
          <ChevronLeft size={16} className="inline-icon" />Previous
        </button>
        <span className="pagination-info">
          Page {currentPage} of {totalParticipantPages}
        </span>
        <button
          className="btn btn-secondary btn-sm"
          onClick={goToNextPage}
          disabled={currentPage === totalParticipantPages}
        >
          Next<ChevronRight size={16} className="inline-icon trailing" />
        </button>
      </div>
    )}
              
            </div>
          )}
        </>
      )}

      {/* Recent Reports */}
      {allReports.length > 0 && (
        <div className="recent-reports">
          <h3><History size={18} className="inline-icon" />Recent Reports</h3>
          <div className="reports-list">
            {allReports.slice(0, 5).map(r => (
              <div 
                key={r.date} 
                className="report-card-small"
                onClick={() => { if (!backend || !loading) setSelectedDate(r.date); }}
              >
                <div className="report-date">
                  <strong>{formatDate(r.date)}</strong>
                  {/* <span className="date-code">{r.date}</span> */}
                </div>
                <div className="report-summary">
                  <span title="Breakfast"><Coffee size={14} className="inline-icon" />{r.breakfast}</span>
                  <span title="Lunch"><Soup size={14} className="inline-icon" />{r.lunch}</span>
                  <span title="Snacks"><Cookie size={14} className="inline-icon" />{r.snacks}</span>
                  <span title="Dinner"><ChefHat size={14} className="inline-icon" />{Number(r.dinner) || 0}</span>
                  <span className="total-badge">{mealTotal(r)} total</span>
                </div>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
};

export default ReportsDashboard;

