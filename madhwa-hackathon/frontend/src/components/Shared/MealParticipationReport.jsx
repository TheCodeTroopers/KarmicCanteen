import { formatAdminDate } from '../../utils/adminDate';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  CalendarDays,
  CheckCircle2,
  CircleSlash,
  Search,
  RefreshCw,
  FileSpreadsheet,
  FileText,
  ChevronLeft,
  ChevronRight
} from 'lucide-react';

import { collection, onSnapshot } from 'firebase/firestore';
import { db } from '../../firebase/config';
import { api, apiEnabled } from '../../utils/api';
import { pollApi } from '../../utils/pollApi';
import { getLocalDateString, getNextWorkingDate, parseLocalDate } from '../../utils/dateUtils';
import { createEmptyMealChoices, isCancelledSelection } from '../../utils/mealSelectionUtils';
import './MealParticipationReport.css';

const backend = apiEnabled('PARTICIPATION');
const MEALS = [
  { key: 'breakfast', label: 'Breakfast' },
  { key: 'lunch', label: 'Lunch' },
  { key: 'snacks', label: 'Snacks' },
  { key: 'dinner', label: 'Dinner' }
];

// The Excel/PDF libraries are large, so they load only when a report is
// exported or previewed instead of with the app.
const loadXlsx = () => import('xlsx');
const loadPdfLibs = async () => {
  const [{ default: jsPDF }, { default: autoTable }] = await Promise.all([
    import('jspdf'),
    import('jspdf-autotable')
  ]);
  return { jsPDF, autoTable };
};

// Supports both the new boolean format and historical arrays.
const hasSelectedMeal = (value) => {
  if (Array.isArray(value)) {
    return value.length > 0;
  }

  return value === true;
};

const getEmployeeName = (employee) =>
  employee.name ||
  employee.fullName ||
  employee.displayName ||
  employee.email ||
  'Unnamed employee';

const MealParticipationReport = () => {
  const [selectedDate, setSelectedDate] = useState(getNextWorkingDate);
  const dateInputRef = useRef(null);

  const stepSelectedDate = (delta) => {
    const base = parseLocalDate(selectedDate) || new Date();
    const next = new Date(base);
    next.setDate(next.getDate() + delta);
    if (next.getDay() === 0) {
      next.setDate(next.getDate() + delta);
    }
    setSelectedDate(getLocalDateString(next));
  };

  const openDatePicker = () => {
    const input = dateInputRef.current;
    if (!input) return;
    if (typeof input.showPicker === 'function') {
      try {
        input.showPicker();
        return;
      } catch {
        // Fallback below if browser blocks showPicker
      }
    }
    input.focus();
    input.click();
  };

  const formattedSelectedDate = formatAdminDate(selectedDate, 'Select date');

  const [employees, setEmployees] = useState([]);
  const [selectionsByUser, setSelectionsByUser] = useState({});

  const [loadingEmployees, setLoadingEmployees] = useState(true);
  const [loadingSelections, setLoadingSelections] = useState(true);

  const [error, setError] = useState('');

  const [activeMeal, setActiveMeal] = useState('breakfast');
  const [listFilter, setListFilter] = useState('opted');
  const [overviewFilter, setOverviewFilter] = useState('all'); // 'all' | 'ordered' | 'notOrdered'

  const [search, setSearch] = useState('');
  const [previewOpen, setPreviewOpen] = useState(false);
  const [previewTab, setPreviewTab] = useState('excel');
  const [pdfUrl, setPdfUrl] = useState(null);
  const [previewLoading, setPreviewLoading] = useState(false);
  const [previewError, setPreviewError] = useState(null);


  useEffect(() => {
    if (!backend) return;
    setEmployees([]);
    setSelectionsByUser({});
    setError('');
    setLoadingEmployees(Boolean(selectedDate));
    setLoadingSelections(Boolean(selectedDate));
    if (!selectedDate) return;
    const poll = pollApi({
      interval: 30000,
      read: signal => api('/participation/' + selectedDate, { signal }),
      onData({ employees: rows }) {
        const submissions = rows.filter(row => row.submitted).map(row => [row.uid, row.meals]);
        setSelectionsByUser(Object.fromEntries(submissions));
        setEmployees(rows);
        setLoadingEmployees(false);
        setLoadingSelections(false);
        setError('');
      },
      onError(err) {
        setEmployees([]);
        setSelectionsByUser({});
        setError(err.message);
        setLoadingEmployees(false);
        setLoadingSelections(false);
      }
    });
    return poll.stop;
  }, [selectedDate]);

  // --------------------------------------------------
  // 1. Listen to the employee directory in real time
  // --------------------------------------------------

  useEffect(() => {
    if (backend) return;
    setLoadingEmployees(true);

    const unsubscribe = onSnapshot(
      collection(db, 'users'),

      (snapshot) => {
        const employeeRows = snapshot.docs
          .map((userDoc) => ({
            uid: userDoc.id,
            ...userDoc.data()
          }))
          .filter((user) =>
            ['employee', 'student'].includes(
              String(user.role || '').toLowerCase()
            ) && user.disabled !== true && user.status !== 'inactive'
          )
          .sort((a, b) =>
            getEmployeeName(a).localeCompare(getEmployeeName(b))
          );

        setEmployees(employeeRows);
        setLoadingEmployees(false);
      },

      (err) => {
        console.error(
          'Meal report employee listener failed:',
          err
        );

        setError(
          'Unable to load the employee directory. Check Firestore read permissions.'
        );

        setLoadingEmployees(false);
      }
    );



  return () => unsubscribe();
  }, []);

  // --------------------------------------------------
  // 2. Listen to meal selections for the selected date
  // --------------------------------------------------

  useEffect(() => {
    if (backend || !selectedDate) return;
    setLoadingSelections(true);
    setError('');

    const unsubscribe = onSnapshot(
      collection(db, 'mealSelections', selectedDate, 'users'),

      (snapshot) => {
        const rows = {};

        snapshot.docs.forEach((selectionDoc) => {
          const data = selectionDoc.data();
          // A cancelled booking counts as "not chosen" for every meal, even
          // older records that still have their meals set to true.
          rows[selectionDoc.id] = isCancelledSelection(data)
            ? { ...data, ...createEmptyMealChoices() }
            : data;
        });

        setSelectionsByUser(rows);
        setLoadingSelections(false);
      },

      (err) => {
        console.error(
          'Meal report selections listener failed:',
          err
        );

        setError(
          'Unable to load meal selections. Check the mealSelections Firestore read rules.'
        );

        setSelectionsByUser({});
        setLoadingSelections(false);
      }
    );



  return () => unsubscribe();
  }, [selectedDate]);

  // --------------------------------------------------
  // 3. Calculate participation counts for each meal
  // --------------------------------------------------

  const mealCounts = useMemo(() => {
    return MEALS.reduce((result, meal) => {
      const opted = employees.filter((employee) =>
        hasSelectedMeal(
          selectionsByUser[employee.uid]?.[meal.key]
        )
      );

      const notOpted = employees.filter((employee) =>
        !hasSelectedMeal(
          selectionsByUser[employee.uid]?.[meal.key]
        )
      );

      result[meal.key] = {
        opted,
        notOpted
      };

      return result;
    }, {});
  }, [employees, selectionsByUser]);

  // --------------------------------------------------
  // 4. Employee list for the selected meal filter
  // --------------------------------------------------

  const visibleEmployees = useMemo(() => {
    const rows =
      mealCounts[activeMeal]?.[
        listFilter === 'opted' ? 'opted' : 'notOpted'
      ] || [];

    const term = search.trim().toLowerCase();

    if (!term) return rows;

    return rows.filter((employee) =>
      [
        getEmployeeName(employee),
        employee.email,
        employee.employeeId,
        employee.department
      ].some((value) =>
        String(value || '').toLowerCase().includes(term)
      )
    );
  }, [mealCounts, activeMeal, listFilter, search]);

  // --------------------------------------------------
  // 5. Search and separation for employee-wise overview
  // --------------------------------------------------

  const orderedEmployees = useMemo(
    () => employees.filter((employee) =>
      MEALS.some((meal) => hasSelectedMeal(selectionsByUser[employee.uid]?.[meal.key]))
    ),
    [employees, selectionsByUser]
  );

  const notOrderedEmployees = useMemo(
    () => employees.filter((employee) =>
      !MEALS.some((meal) => hasSelectedMeal(selectionsByUser[employee.uid]?.[meal.key]))
    ),
    [employees, selectionsByUser]
  );

  const matchesSearch = useCallback((employee) => {
    const term = search.trim().toLowerCase();
    if (!term) return true;
    return [
      getEmployeeName(employee),
      employee.email,
      employee.employeeId,
      employee.department
    ].some((value) =>
      String(value || '').toLowerCase().includes(term)
    );
  }, [search]);

  const filteredOrderedEmployees = useMemo(
    () => orderedEmployees.filter(matchesSearch),
    [orderedEmployees, matchesSearch]
  );

  const filteredNotOrderedEmployees = useMemo(
    () => notOrderedEmployees.filter(matchesSearch),
    [notOrderedEmployees, matchesSearch]
  );

  const busy = !selectedDate || loadingEmployees || loadingSelections;

  // Export data is based on the complete employee directory for the
  // selected date, not the current on-screen search/filter.
  const getEmployeeMealStatus = useCallback((employee, meal) => {
    const selection = selectionsByUser[employee.uid];
    const chosen = hasSelectedMeal(selection?.[meal.key]);

    return {
      chosen,
      submitted: Boolean(selection),
      status: chosen ? 'Chosen' : selection ? 'Not chosen' : 'Not submitted'
    };
  }, [selectionsByUser]);

  const getExportRows = (list) => list.map((employee) => {
    const row = {
      Employee: getEmployeeName(employee),
      'Employee ID': employee.employeeId || '',
      Department: employee.department || '',
      Email: employee.email || ''
    };

    MEALS.forEach((meal) => {
      row[meal.label] = getEmployeeMealStatus(employee, meal).status;
    });

    return row;
  });

  const fileDate = formattedSelectedDate.replaceAll('/', '-');

  const downloadExcelReport = async () => {
    if (busy || employees.length === 0) return;

    const XLSX = await loadXlsx();
    const workbook = XLSX.utils.book_new();
    const summaryRows = [
      ['Meal Participation Report'],
      ['Meal date', formattedSelectedDate],
      ['Total employees', employees.length],
      ['Ordered (at least one meal)', orderedEmployees.length],
      ['Not ordered', notOrderedEmployees.length],
      [],
      ['Meal', 'Opted in', 'Not opted in', 'Not submitted']
    ];

    MEALS.forEach((meal) => {
      const opted = mealCounts[meal.key]?.opted || [];
      const notOpted = mealCounts[meal.key]?.notOpted || [];
      const notSubmitted = notOpted.filter(
        (employee) => !selectionsByUser[employee.uid]
      ).length;

      summaryRows.push([
        meal.label,
        opted.length,
        notOpted.length,
        notSubmitted
      ]);
    });

    const summarySheet = XLSX.utils.aoa_to_sheet(summaryRows);
    summarySheet['!cols'] = [
      { wch: 26 }, { wch: 16 }, { wch: 18 }, { wch: 18 }
    ];
    XLSX.utils.book_append_sheet(workbook, summarySheet, 'Summary');

    const employeeCols = [
      { wch: 26 }, { wch: 18 }, { wch: 20 }, { wch: 30 },
      { wch: 18 }, { wch: 18 }, { wch: 18 }, { wch: 18 }
    ];


    const appendEmployees = (name, employees, emptyMessage) => {
      const sheet = XLSX.utils.aoa_to_sheet([['Meal date', formattedSelectedDate]]);
      if (employees.length) {
        XLSX.utils.sheet_add_json(sheet, getExportRows(employees), { origin: 'A2' });
      } else {
        XLSX.utils.sheet_add_aoa(sheet, [[emptyMessage]], { origin: 'A2' });
      }
      sheet['!cols'] = employeeCols;
      XLSX.utils.book_append_sheet(workbook, sheet, name);
    };
    appendEmployees('Ordered', orderedEmployees, 'No employees ordered meals for this date');
    appendEmployees('Not Ordered', notOrderedEmployees, 'All employees ordered meals for this date');

    MEALS.forEach((meal) => {
      const opted = mealCounts[meal.key]?.opted || [];
      const notOpted = mealCounts[meal.key]?.notOpted || [];
      const aoa = [
        ['Meal date', formattedSelectedDate],
        [`${meal.label} — Ordered (${opted.length})`],
        ['Employee', 'Employee ID', 'Department', 'Email', 'Selection status'],
        ...(opted.length > 0
          ? opted.map((employee) => [
              getEmployeeName(employee),
              employee.employeeId || '',
              employee.department || '',
              employee.email || '',
              getEmployeeMealStatus(employee, meal).status
            ])
          : [['None']]),
        [],
        [`${meal.label} — Not Ordered (${notOpted.length})`],
        ['Employee', 'Employee ID', 'Department', 'Email', 'Selection status'],
        ...(notOpted.length > 0
          ? notOpted.map((employee) => [
              getEmployeeName(employee),
              employee.employeeId || '',
              employee.department || '',
              employee.email || '',
              getEmployeeMealStatus(employee, meal).status
            ])
          : [['None']])
      ];
      const sheet = XLSX.utils.aoa_to_sheet(aoa);
      sheet['!cols'] = [
        { wch: 26 }, { wch: 18 }, { wch: 20 }, { wch: 30 }, { wch: 20 }
      ];
      XLSX.utils.book_append_sheet(workbook, sheet, meal.label);
    });

    XLSX.writeFile(workbook, `meal-participation-${fileDate}.xlsx`);
  };

  const buildPdfDocument = useCallback(async () => {
    const { jsPDF, autoTable } = await loadPdfLibs();
    const pdf = new jsPDF({ orientation: 'landscape', unit: 'mm', format: 'a4' });
    const pageWidth = pdf.internal.pageSize.getWidth();
    const addFooter = () => {
      pdf.setFontSize(8);
      pdf.text(
        `Meal Participation Report | ${formattedSelectedDate}`,
        14,
        pdf.internal.pageSize.getHeight() - 7
      );
    };

    pdf.setFontSize(17);
    pdf.text('Meal Participation Report', 14, 16);
    pdf.setFontSize(10);
    pdf.text(`Meal date: ${formattedSelectedDate}`, 14, 23);
    pdf.text(
      `Total: ${employees.length}  |  Ordered: ${orderedEmployees.length}  |  Not ordered: ${notOrderedEmployees.length}`,
      pageWidth - 14,
      23,
      { align: 'right' }
    );

    const summaryBody = MEALS.map((meal) => {
      const opted = mealCounts[meal.key]?.opted || [];
      const notOpted = mealCounts[meal.key]?.notOpted || [];
      const notSubmitted = notOpted.filter(
        (employee) => !selectionsByUser[employee.uid]
      ).length;
      return [meal.label, opted.length, notOpted.length, notSubmitted];
    });

    pdf.setFontSize(12);
    pdf.text('Meal Summary', 14, 33);
    autoTable(pdf, {
      startY: 37,
      head: [['Meal', 'Opted in', 'Not opted in', 'Not submitted']],
      body: summaryBody,
      theme: 'grid',
      styles: { fontSize: 9, cellPadding: 2.5 },
      headStyles: { fillColor: [48, 83, 145] }
    });

    const orderedY = pdf.lastAutoTable.finalY + 10;
    pdf.setFontSize(12);
    pdf.text(`Ordered Employees (${orderedEmployees.length})`, 14, orderedY);
    autoTable(pdf, {
      startY: orderedY + 4,
      head: [[
        'Employee', 'Employee ID', 'Department',
        'Breakfast', 'Lunch', 'Snacks', 'Dinner'
      ]],
      body: orderedEmployees.length > 0
        ? orderedEmployees.map((employee) => [
            getEmployeeName(employee),
            employee.employeeId || '—',
            employee.department || '—',
            ...MEALS.map((meal) => getEmployeeMealStatus(employee, meal).status)
          ])
        : [['No employees ordered meals for this date', '', '', '', '', '', '']],
      theme: 'grid',
      styles: { fontSize: 7.5, cellPadding: 2 },
      headStyles: { fillColor: [22, 163, 74] },
      margin: { left: 14, right: 14 }
    });

    const notOrderedY = pdf.lastAutoTable.finalY + 10;
    pdf.setFontSize(12);
    pdf.text(`Not Ordered Employees (${notOrderedEmployees.length})`, 14, notOrderedY);
    autoTable(pdf, {
      startY: notOrderedY + 4,
      head: [[
        'Employee', 'Employee ID', 'Department',
        'Breakfast', 'Lunch', 'Snacks', 'Dinner'
      ]],
      body: notOrderedEmployees.length > 0
        ? notOrderedEmployees.map((employee) => [
            getEmployeeName(employee),
            employee.employeeId || '—',
            employee.department || '—',
            ...MEALS.map((meal) => getEmployeeMealStatus(employee, meal).status)
          ])
        : [['All employees ordered meals for this date', '', '', '', '', '', '']],
      theme: 'grid',
      styles: { fontSize: 7.5, cellPadding: 2 },
      headStyles: { fillColor: [100, 116, 139] },
      margin: { left: 14, right: 14 }
    });

    MEALS.forEach((meal) => {
      const opted = mealCounts[meal.key]?.opted || [];
      const notOpted = mealCounts[meal.key]?.notOpted || [];
      pdf.addPage('a4', 'landscape');
      pdf.setFontSize(14);
      pdf.text(`${meal.label} — Employee Details`, 14, 16);

      pdf.setFontSize(11);
      pdf.text(`Ordered (${opted.length})`, 14, 24);
      autoTable(pdf, {
        startY: 28,
        head: [['Employee', 'Employee ID', 'Department', 'Email', 'Selection status']],
        body: opted.length > 0
          ? opted.map((employee) => [
              getEmployeeName(employee),
              employee.employeeId || '—',
              employee.department || '—',
              employee.email || '—',
              getEmployeeMealStatus(employee, meal).status
            ])
          : [['No employees ordered this meal', '', '', '', '']],
        theme: 'grid',
        styles: { fontSize: 8, cellPadding: 2.5 },
        headStyles: { fillColor: [22, 163, 74] },
        margin: { left: 14, right: 14 }
      });

      const mealNotOrderedY = pdf.lastAutoTable.finalY + 9;
      pdf.setFontSize(11);
      pdf.text(`Not Ordered (${notOpted.length})`, 14, mealNotOrderedY);
      autoTable(pdf, {
        startY: mealNotOrderedY + 4,
        head: [['Employee', 'Employee ID', 'Department', 'Email', 'Selection status']],
        body: notOpted.length > 0
          ? notOpted.map((employee) => [
              getEmployeeName(employee),
              employee.employeeId || '—',
              employee.department || '—',
              employee.email || '—',
              getEmployeeMealStatus(employee, meal).status
            ])
          : [['All employees ordered this meal', '', '', '', '']],
        theme: 'grid',
        styles: { fontSize: 8, cellPadding: 2.5 },
        headStyles: { fillColor: [100, 116, 139] },
        margin: { left: 14, right: 14 }
      });
    });

    // A page may contain several tables. Add the date once per page.
    for (let page = 1; page <= pdf.getNumberOfPages(); page++) {
      pdf.setPage(page);
      addFooter();
    }
    return pdf;
  }, [formattedSelectedDate, employees.length, orderedEmployees, notOrderedEmployees, mealCounts, selectionsByUser, getEmployeeMealStatus]);

  const downloadPdfReport = async () => {
    if (busy || employees.length === 0) return;
    const pdf = await buildPdfDocument();
    pdf.save(`meal-participation-${fileDate}.pdf`);
  };

  const closePreview = () => {
    setPreviewOpen(false);
    setPreviewError(null);
    setPdfUrl((prev) => {
      if (prev) URL.revokeObjectURL(prev);
      return null;
    });
  };

  useEffect(() => {
    if (!previewOpen || previewTab !== 'pdf') {
      setPreviewLoading(false);
      setPreviewError(null);
      setPdfUrl((prev) => {
        if (prev) URL.revokeObjectURL(prev);
        return null;
      });
      return;
    }

    let cancelled = false;
    let objectUrl = null;

    const generate = async () => {
      try {
        setPreviewLoading(true);
        setPreviewError(null);
        const pdf = await buildPdfDocument();
        const blob = pdf.output('blob');
        objectUrl = URL.createObjectURL(blob);
        if (!cancelled) {
          setPdfUrl((prev) => {
            if (prev) URL.revokeObjectURL(prev);
            return objectUrl;
          });
        } else {
          URL.revokeObjectURL(objectUrl);
        }
      } catch (err) {
        console.error('PDF preview generation failed', err);
        if (!cancelled) {
          setPreviewError('Failed to generate PDF preview.');
        }
      } finally {
        if (!cancelled) {
          setPreviewLoading(false);
        }
      }
    };

    generate();

    return () => {
      cancelled = true;
      if (objectUrl) {
        URL.revokeObjectURL(objectUrl);
      }
    };
  }, [previewOpen, previewTab, buildPdfDocument]);

  // --------------------------------------------------
  // UI
  // --------------------------------------------------

  return (
    <section className="meal-participation">

      {/* Header and date selector */}

      <div className="mpr-header">
        <div>
          <h2>Employee Meal Participation</h2>

          <p>
            See who selected each meal and who has not opted in.
          </p>
        </div>

        <div className="mpr-export-actions">
          <button
            type="button"
            className="mpr-export-button mpr-preview"
            onClick={() => setPreviewOpen(true)}
            disabled={busy || employees.length === 0}
            title="Preview the report before downloading"
          >
            <FileText size={16} />
            Preview Report
          </button>

          <button
            type="button"
            className="mpr-export-button"
            onClick={downloadExcelReport}
            disabled={busy || employees.length === 0}
            title="Download Excel report"
          >
            <FileSpreadsheet size={16} />
            Download Excel
          </button>

          <button
            type="button"
            className="mpr-export-button"
            onClick={downloadPdfReport}
            disabled={busy || employees.length === 0}
            title="Download PDF report"
          >
            <FileText size={16} />
            Download PDF
          </button>
        </div>

        <div className="mpr-date-stepper" role="group" aria-label="Meal date selector">
          <button
            type="button"
            className="mpr-date-step-btn"
            onClick={() => stepSelectedDate(-1)}
            aria-label="Previous day"
            title="Previous day"
          >
            <ChevronLeft size={16} />
          </button>

          <button
            type="button"
            className="mpr-date-display-btn"
            onClick={openDatePicker}
            title="Click to pick a date"
          >
            <CalendarDays size={16} />
            <span>{formattedSelectedDate}</span>
          </button>

          <input
            ref={dateInputRef}
            type="date"
            className="mpr-date-hidden-input"
            value={selectedDate}
            onChange={(event) => event.target.value && setSelectedDate(event.target.value)}
            tabIndex={-1}
            aria-hidden="true"
          />

          <button
            type="button"
            className="mpr-date-step-btn"
            onClick={() => stepSelectedDate(1)}
            aria-label="Next day"
            title="Next day"
          >
            <ChevronRight size={16} />
          </button>
        </div>
      </div>

      {previewOpen && (
  <div className="mpr-preview-modal-overlay" onClick={closePreview}>
    <div className="mpr-preview-modal-card" onClick={e => e.stopPropagation()} role="dialog" aria-modal="true">
      <div className="mpr-preview-header">
        <h3>Report Preview</h3>
          <div className="mpr-preview-tabs">
            <button
              type="button"
              className={previewTab === 'excel' ? 'active' : ''}
              onClick={() => setPreviewTab('excel')}
            >
              Excel Preview
            </button>
            <button
              type="button"
              className={previewTab === 'pdf' ? 'active' : ''}
              onClick={() => setPreviewTab('pdf')}
            >
              PDF Preview
            </button>
          </div>
        <button
          type="button"
          className="mpr-close-button"
          onClick={closePreview}
          aria-label="Close preview"
        >
          ×
        </button>
      </div>

      <div className="mpr-preview-content">
        {previewTab === 'excel' && (
          <>
            <p className="mpr-preview-meta">
              <strong>Meal date:</strong> {formattedSelectedDate} &nbsp;|&nbsp;{' '}
              <strong>Total employees:</strong> {employees.length} &nbsp;|&nbsp;{' '}
              <strong>Ordered:</strong> {orderedEmployees.length} &nbsp;|&nbsp;{' '}
              <strong>Not ordered:</strong> {notOrderedEmployees.length}
            </p>
            <h4>Summary</h4>
            <table className="mpr-preview-table">
              <thead>
                <tr>
                  <th>Meal</th>
                  <th>Opted in</th>
                  <th>Not opted in</th>
                  <th>Not submitted</th>
                </tr>
              </thead>
              <tbody>
                {MEALS.map((meal) => {
                  const opted = mealCounts[meal.key]?.opted || [];
                  const notOpted = mealCounts[meal.key]?.notOpted || [];
                  const notSubmitted = notOpted.filter((e) => !selectionsByUser[e.uid]).length;
                  return (
                    <tr key={meal.key}>
                      <td>{meal.label}</td>
                      <td>{opted.length}</td>
                      <td>{notOpted.length}</td>
                      <td>{notSubmitted}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
            <h4 className="mpr-preview-group-heading is-ordered">Ordered ({orderedEmployees.length})</h4>
            {orderedEmployees.length === 0 ? (
              <p className="mpr-preview-status">No employees ordered meals for this date.</p>
            ) : (
              <table className="mpr-preview-table">
                <thead>
                  <tr>
                    <th>Employee</th>
                    <th>Employee ID</th>
                    <th>Department</th>
                    {MEALS.map((meal) => (
                      <th key={meal.key}>{meal.label}</th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {orderedEmployees.map((employee) => (
                    <tr key={employee.uid}>
                      <td>{getEmployeeName(employee)}</td>
                      <td>{employee.employeeId || ''}</td>
                      <td>{employee.department || ''}</td>
                      {MEALS.map((meal) => (
                        <td key={meal.key}>{getEmployeeMealStatus(employee, meal).status}</td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
            <h4 className="mpr-preview-group-heading is-not-ordered">Not Ordered ({notOrderedEmployees.length})</h4>
            {notOrderedEmployees.length === 0 ? (
              <p className="mpr-preview-status">All employees ordered meals for this date.</p>
            ) : (
              <table className="mpr-preview-table">
                <thead>
                  <tr>
                    <th>Employee</th>
                    <th>Employee ID</th>
                    <th>Department</th>
                    {MEALS.map((meal) => (
                      <th key={meal.key}>{meal.label}</th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {notOrderedEmployees.map((employee) => (
                    <tr key={employee.uid}>
                      <td>{getEmployeeName(employee)}</td>
                      <td>{employee.employeeId || ''}</td>
                      <td>{employee.department || ''}</td>
                      {MEALS.map((meal) => (
                        <td key={meal.key}>{getEmployeeMealStatus(employee, meal).status}</td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            )}

          </>
        )}
        {previewTab === 'pdf' && (
          previewLoading ? (
            <p className="mpr-preview-status">Generating PDF preview…</p>
          ) : previewError ? (
            <p className="mpr-error">{previewError}</p>
          ) : pdfUrl ? (
            <iframe
              className="mpr-preview-pdf"
              src={pdfUrl}
              title="Meal Participation PDF Preview"
            />
          ) : null
        )}
      </div>

      <div className="mpr-preview-footer">
        <button
          type="button"
          className="mpr-export-button"
          onClick={closePreview}
        >
          Close
        </button>
      </div>
    </div>
  </div>
)}
{error && (
        <div className="mpr-error" role="alert">
          {error}
        </div>
      )}

      {/* Meal summary cards */}

      <div className="mpr-summary-grid">
        {MEALS.map((meal) => {
          const counts = mealCounts[meal.key] || {
            opted: [],
            notOpted: []
          };

      

  return (
            <button
              type="button"
              key={meal.key}
              className={`mpr-summary-card ${
                activeMeal === meal.key ? 'active' : ''
              }`}
              onClick={() => setActiveMeal(meal.key)}
            >
              <span className="mpr-meal-name">
                {meal.label}
              </span>

              <strong>
                {counts.opted.length}
                <small> / {employees.length}</small>
              </strong>

              <span className="mpr-card-caption">
                Opted in
              </span>

              <span className="mpr-card-secondary">
                {counts.notOpted.length} not opted in
              </span>
            </button>
          );
        })}
      </div>

      {/* NEW: Employee-wise meal selection overview */}

      <div className="mpr-list-panel mpr-overview-panel">

        <div className="mpr-list-heading">
          <div>
            <h3>Employee-wise Meal Selections</h3>

            <p>
              Complete meal selection status for every employee.
            </p>
          </div>

          <div className="mpr-search">
            <Search size={16} />

            <input
              value={search}
              onChange={(event) => setSearch(event.target.value)}
              placeholder="Search employees..."
              aria-label="Search employees"
            />
          </div>
        </div>

        <div className="mpr-filter-tabs">
          <button
            type="button"
            className={overviewFilter === 'all' ? 'active' : ''}
            onClick={() => setOverviewFilter('all')}
          >
            All ({employees.length})
          </button>
          <button
            type="button"
            className={overviewFilter === 'ordered' ? 'active' : ''}
            onClick={() => setOverviewFilter('ordered')}
          >
            <CheckCircle2 size={15} />
            Ordered ({orderedEmployees.length})
          </button>
          <button
            type="button"
            className={overviewFilter === 'notOrdered' ? 'active' : ''}
            onClick={() => setOverviewFilter('notOrdered')}
          >
            <CircleSlash size={15} />
            Not ordered ({notOrderedEmployees.length})
          </button>
        </div>

        {busy ? (
          <div className="mpr-state">
            <RefreshCw size={20} className="mpr-spin" />
            Loading participation data...
          </div>
        ) : (
          <>
            {(overviewFilter === 'all' || overviewFilter === 'ordered') && (
              <div className="mpr-group-block">
                <h4 className="mpr-group-heading is-ordered">
                  <CheckCircle2 size={15} />
                  Ordered ({filteredOrderedEmployees.length})
                </h4>
                {filteredOrderedEmployees.length === 0 ? (
                  <div className="mpr-state">No employees ordered meals for this date.</div>
                ) : (
                  <div className="mpr-table-wrap">
                    <table className="mpr-table mpr-all-meals-table">
                      <thead>
                        <tr>
                          <th>Employee</th>
                          <th>Employee ID</th>
                          <th>Department</th>
                          {MEALS.map((meal) => (
                            <th key={meal.key}>{meal.label}</th>
                          ))}
                        </tr>
                      </thead>
                      <tbody>
                        {filteredOrderedEmployees.map((employee) => {
                          const employeeSelection = selectionsByUser[employee.uid];
                          return (
                            <tr key={employee.uid}>
                              <td>
                                <div className="mpr-employee">
                                  <span className="mpr-avatar">
                                    {getEmployeeName(employee).slice(0, 1).toUpperCase()}
                                  </span>
                                  <span>
                                    <strong>{getEmployeeName(employee)}</strong>
                                    <small>{employee.email || '—'}</small>
                                  </span>
                                </div>
                              </td>
                              <td>{employee.employeeId || '—'}</td>
                              <td>{employee.department || '—'}</td>
                              {MEALS.map((meal) => {
                                const chosen = hasSelectedMeal(employeeSelection?.[meal.key]);
                                return (
                                  <td key={meal.key}>
                                    <span
                                      className={`mpr-status ${chosen ? 'opted' : 'not-opted'}`}
                                      title={chosen ? 'Employee selected this meal' : 'Employee did not select this meal'}
                                    >
                                      {chosen ? 'Chosen' : 'Not chosen'}
                                    </span>
                                  </td>
                                );
                              })}
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>
            )}

            {(overviewFilter === 'all' || overviewFilter === 'notOrdered') && (
              <div className="mpr-group-block">
                <h4 className="mpr-group-heading is-not-ordered">
                  <CircleSlash size={15} />
                  Not Ordered ({filteredNotOrderedEmployees.length})
                </h4>
                {filteredNotOrderedEmployees.length === 0 ? (
                  <div className="mpr-state">All employees ordered meals for this date.</div>
                ) : (
                  <div className="mpr-table-wrap">
                    <table className="mpr-table mpr-all-meals-table">
                      <thead>
                        <tr>
                          <th>Employee</th>
                          <th>Employee ID</th>
                          <th>Department</th>
                          {MEALS.map((meal) => (
                            <th key={meal.key}>{meal.label}</th>
                          ))}
                        </tr>
                      </thead>
                      <tbody>
                        {filteredNotOrderedEmployees.map((employee) => {
                          const employeeSelection = selectionsByUser[employee.uid];
                          return (
                            <tr key={employee.uid}>
                              <td>
                                <div className="mpr-employee">
                                  <span className="mpr-avatar">
                                    {getEmployeeName(employee).slice(0, 1).toUpperCase()}
                                  </span>
                                  <span>
                                    <strong>{getEmployeeName(employee)}</strong>
                                    <small>{employee.email || '—'}</small>
                                  </span>
                                </div>
                              </td>
                              <td>{employee.employeeId || '—'}</td>
                              <td>{employee.department || '—'}</td>
                              {MEALS.map((meal) => (
                                <td key={meal.key}>
                                  <span
                                    className="mpr-status not-opted"
                                    title={!employeeSelection ? 'No meal selection submitted for this date' : 'Employee did not select this meal'}
                                  >
                                    Not chosen
                                  </span>
                                  {!employeeSelection && (
                                    <small className="mpr-cell-note">Not submitted</small>
                                  )}
                                </td>
                              ))}
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>
            )}
          </>
        )}
      </div>

      {/* Existing individual meal participation list */}

      <div className="mpr-list-panel">

        <div className="mpr-list-heading">

          <div>
            <h3>
              {MEALS.find(
                (meal) => meal.key === activeMeal
              )?.label} Employees
            </h3>

            <p>
              {listFilter === 'opted'
                ? 'Employees who selected this meal'
                : 'Employees who did not select this meal'}
            </p>
          </div>

          <div className="mpr-search">
            <Search size={16} />

            <input
              value={search}
              onChange={(event) => setSearch(event.target.value)}
              placeholder="Search employees..."
            />
          </div>

        </div>

        <div className="mpr-filter-tabs">

          <button
            type="button"
            className={
              listFilter === 'opted' ? 'active' : ''
            }
            onClick={() => setListFilter('opted')}
          >
            <CheckCircle2 size={15} />

            Opted in (
              {mealCounts[activeMeal]?.opted.length || 0}
            )
          </button>

          <button
            type="button"
            className={
              listFilter === 'notOpted' ? 'active' : ''
            }
            onClick={() => setListFilter('notOpted')}
          >
            <CircleSlash size={15} />

            Not opted in (
              {mealCounts[activeMeal]?.notOpted.length || 0}
            )
          </button>

        </div>

        {busy ? (
          <div className="mpr-state">
            <RefreshCw size={20} className="mpr-spin" />
            Loading participation data...
          </div>
        ) : visibleEmployees.length === 0 ? (
          <div className="mpr-state">
            No employees found in this list.
          </div>
        ) : (
          <div className="mpr-table-wrap">

            <table className="mpr-table">

              <thead>
                <tr>
                  <th>Employee</th>
                  <th>Employee ID</th>
                  <th>Department</th>
                  <th>Selection status</th>
                </tr>
              </thead>

              <tbody>
                {visibleEmployees.map((employee) => {
                  const submitted = Boolean(
                    selectionsByUser[employee.uid]
                  );

              

  return (
                    <tr key={employee.uid}>

                      <td>
                        <div className="mpr-employee">

                          <span className="mpr-avatar">
                            {getEmployeeName(employee)
                              .slice(0, 1)
                              .toUpperCase()}
                          </span>

                          <span>
                            <strong>
                              {getEmployeeName(employee)}
                            </strong>

                            <small>
                              {employee.email || '—'}
                            </small>
                          </span>

                        </div>
                      </td>

                      <td>
                        {employee.employeeId || '—'}
                      </td>

                      <td>
                        {employee.department || '—'}
                      </td>

                      <td>
                        {listFilter === 'opted' ? (
                          <span className="mpr-status opted">
                            Opted in
                          </span>
                        ) : (
                          <span
                            className={`mpr-status ${
                              submitted
                                ? 'not-opted'
                                : 'not-submitted'
                            }`}
                          >
                            {submitted
                              ? 'Not selected'
                              : 'Not submitted'}
                          </span>
                        )}
                      </td>

                    </tr>
                  );
                })}
              </tbody>

            </table>
          </div>
        )}
      </div>

      <p className="mpr-footnote">
        Employees without a selection document are included under
        "Not opted in" and marked "Not submitted".{' '}
        {backend ? 'Updates every 30 seconds and on reconnect.' : 'Changes update automatically as Firestore data changes.'}
      </p>

    </section>
  );
};

export default MealParticipationReport;
