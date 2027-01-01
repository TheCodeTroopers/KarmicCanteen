// src/components/Admin/AnalyticsDashboard.jsx
import { useCallback, useState, useEffect, useRef } from 'react';
import { api, apiEnabled } from '../../utils/api';
import { pollApi } from '../../utils/pollApi';
import { collection, getDocs } from 'firebase/firestore';
import { db } from '../../firebase/config';
import { getNextWorkingDate, parseLocalDate } from '../../utils/dateUtils';
import { isMealActive } from '../../utils/mealSelectionUtils';
import { RefreshCw, Users, CheckCircle2, Utensils, Coffee, Soup, Cookie, ChefHat } from 'lucide-react';
import './AnalyticsDashboard.css';

const formatShortDateLabel = (dateStr) => {
  const date = parseLocalDate(dateStr);
  if (!date) return dateStr;
  return date.toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric' });
};

const polarToCartesian = (cx, cy, r, angleDeg) => {
  const rad = ((angleDeg - 90) * Math.PI) / 180;
  return {
    x: cx + r * Math.cos(rad),
    y: cy + r * Math.sin(rad)
  };
};

const describeDonutSlice = (cx, cy, outerR, innerR, startAngle, endAngle) => {
  const outerStart = polarToCartesian(cx, cy, outerR, endAngle);
  const outerEnd = polarToCartesian(cx, cy, outerR, startAngle);
  const innerStart = polarToCartesian(cx, cy, innerR, startAngle);
  const innerEnd = polarToCartesian(cx, cy, innerR, endAngle);
  const largeArc = endAngle - startAngle > 180 ? 1 : 0;
  return [
    `M ${outerStart.x} ${outerStart.y}`,
    `A ${outerR} ${outerR} 0 ${largeArc} 0 ${outerEnd.x} ${outerEnd.y}`,
    `L ${innerStart.x} ${innerStart.y}`,
    `A ${innerR} ${innerR} 0 ${largeArc} 1 ${innerEnd.x} ${innerEnd.y}`,
    'Z'
  ].join(' ');
};

const backend = apiEnabled('ANALYTICS');

const AnalyticsDashboard = () => {
  const poll = useRef(null);
  const [selectedDate, setSelectedDate] = useState(getNextWorkingDate);
  const [error, setError] = useState('');
  const [analytics, setAnalytics] = useState({
    totalEmployees: 0,
    todayParticipants: 0,
    totalMealsOrdered: 0,
    participationRate: 0,
    breakfastOrders: 0,
    lunchOrders: 0,
    snacksOrders: 0,
    dinnerOrders: 0
  });
  const [loading, setLoading] = useState(true);
  const [lastUpdated, setLastUpdated] = useState(new Date());
  const [hoveredMeal, setHoveredMeal] = useState(null);
  const [selectedMeal, setSelectedMeal] = useState(null);

  const fetchAnalytics = useCallback(async (date = selectedDate) => {
    try {
      setLoading(true);

      // Fetch active employees only (exclude blocked/inactive accounts; matches legacy student role too)
      const usersSnapshot = await getDocs(collection(db, 'users'));
      const employees = usersSnapshot.docs.filter((docSnap) => {
        const d = docSnap.data();
        const isEmployee = d.role === 'student' || d.role === 'employee';
        const isInactive = d.disabled === true || d.status === 'inactive';
        return isEmployee && !isInactive;
      });
      const totalEmployees = employees.length;

      // Initialize counts
      let breakfastCount = 0;
      let lunchCount = 0;
      let snacksCount = 0;
      let dinnerCount = 0;
      const participatingUsers = new Set();

      try {
        // Fetch meal selections for the selected planning date
        const selectionsPath = collection(db, 'mealSelections', date, 'users');
        const selectionsSnapshot = await getDocs(selectionsPath);

        // isMealActive skips cancelled bookings and empty item lists
        selectionsSnapshot.docs.forEach(doc => {
          const data = doc.data();
          if (isMealActive(data, 'breakfast')) {
            breakfastCount++;
            participatingUsers.add(doc.id);
          }
          if (isMealActive(data, 'lunch')) {
            lunchCount++;
            participatingUsers.add(doc.id);
          }
          if (isMealActive(data, 'snacks')) {
            snacksCount++;
            participatingUsers.add(doc.id);
          }
          if (isMealActive(data, 'dinner')) {
            dinnerCount++;
            participatingUsers.add(doc.id);
          }
        });
      } catch (error) {
        console.log('No meal selections found for', date, error);
        // Continue with zero counts if no selections exist yet
      }

      const todayParticipants = participatingUsers.size;
      const totalMealsOrdered = breakfastCount + lunchCount + snacksCount + dinnerCount;
      const participationRate = totalEmployees > 0 
        ? ((todayParticipants / totalEmployees) * 100).toFixed(1)
        : 0;

      setAnalytics({
        totalEmployees,
        todayParticipants,
        totalMealsOrdered,
        participationRate,
        breakfastOrders: breakfastCount,
        lunchOrders: lunchCount,
        snacksOrders: snacksCount,
        dinnerOrders: dinnerCount
      });

      setLastUpdated(new Date());
      setLoading(false);
    } catch (error) {
      console.error('Error fetching analytics:', error);
      setLoading(false);
    }
  }, [selectedDate]);

  useEffect(() => {
    if (backend) {
      poll.current = pollApi({
        interval: 300000,
        read: signal => api('/analytics/dashboard?date=' + selectedDate, { signal }),
        onData(data) {
          setAnalytics(data);
          setLastUpdated(new Date());
          setError('');
          setLoading(false);
        },
        onError(err) {
          setError(err.message);
          setLoading(false);
        }
      });
      return () => poll.current.stop();
    }
    fetchAnalytics(selectedDate);
    // Refresh every 5 minutes
    const interval = setInterval(() => fetchAnalytics(selectedDate), 300000);
    return () => clearInterval(interval);
  }, [fetchAnalytics, selectedDate]);

  const formatTime = (date) => {
    return date.toLocaleTimeString('en-US', { 
      hour: 'numeric', 
      minute: '2-digit',
      hour12: true 
    });
  };

  const getMealPercentage = (mealCount) => {
    if (analytics.totalMealsOrdered === 0) return 0;
    return ((mealCount / analytics.totalMealsOrdered) * 100).toFixed(0);
  };

  const getChartData = () => {
    const total = analytics.totalMealsOrdered || 1;
    return [
      { 
        name: 'Breakfast', 
        value: analytics.breakfastOrders,
        percentage: (analytics.breakfastOrders / total * 100).toFixed(0),
        color: '#f59e0b'
      },
      { 
        name: 'Lunch', 
        value: analytics.lunchOrders,
        percentage: (analytics.lunchOrders / total * 100).toFixed(0),
        color: '#10b981'
      },
      { 
        name: 'Snacks', 
        value: analytics.snacksOrders,
        percentage: (analytics.snacksOrders / total * 100).toFixed(0),
        color: '#a855f7'
      },
      {
        name: 'Dinner',
        value: analytics.dinnerOrders,
        percentage: (analytics.dinnerOrders / total * 100).toFixed(0),
        color: '#6366f1'
      }
    ];
  };

  if (loading) {
    return (
      <div className="analytics-dashboard">
        <div className="analytics-header">
          <h2>Analytics Dashboard</h2>
        </div>
        <div className="loading-state">Loading analytics...</div>
      </div>
    );
  }

  if (error) {
    return (
      <div className="analytics-dashboard">
        <p role="alert">{error}</p>
        <button className="btn btn-secondary" onClick={() => poll.current.refresh()}>Retry</button>
      </div>
    );
  }

  const chartData = getChartData();

  return (
    <div className="analytics-dashboard">
      <div className="analytics-header">
        <div>
          <h2>Analytics Dashboard</h2>
          <span className="last-updated">Last updated: {formatTime(lastUpdated)}</span>
        </div>
        <div style={{ display: 'flex', alignItems: 'center', gap: '10px', flexWrap: 'wrap' }}>
          <input
            type="date"
            value={selectedDate}
            onChange={(e) => e.target.value && setSelectedDate(e.target.value)}
            aria-label="Select analytics date"
            style={{
              height: '38px',
              padding: '0 10px',
              borderRadius: '8px',
              border: '1px solid #cbd5e1',
              background: '#ffffff',
              color: 'var(--text-primary, #0f172a)',
              font: 'inherit',
              fontSize: '14px'
            }}
          />
          <button 
            className="btn btn-secondary refresh-btn" 
            onClick={backend ? () => poll.current.refresh() : () => fetchAnalytics(selectedDate)}
            disabled={loading}
          >
            <RefreshCw size={16} className="inline-icon" />Refresh
          </button>
        </div>
      </div>

      {/* Stats Cards */}
      <div className="stats-grid">
        <div className="stat-card">
          <div className="stat-icon" style={{ background: '#e0f2fe' }}>
            <Users size={28} style={{ color: '#0284c7' }} />
          </div>
          <div className="stat-content">
            <div className="stat-value">{analytics.totalEmployees}</div>
            <div className="stat-label">Total Employees</div>
          </div>
        </div>

        <div className="stat-card">
          <div className="stat-icon" style={{ background: '#dcfce7' }}>
            <CheckCircle2 size={28} style={{ color: '#16a34a' }} />
          </div>
          <div className="stat-content">
            <div className="stat-value">{analytics.todayParticipants}</div>
            <div className="stat-label">Participants · {formatShortDateLabel(selectedDate)}</div>
          </div>
        </div>

        <div className="stat-card full-width">
          <div className="stat-icon" style={{ background: '#fef3c7' }}>
            <Utensils size={28} style={{ color: '#d97706' }} />
          </div>
          <div className="stat-content">
            <div className="stat-value">{analytics.totalMealsOrdered}</div>
            <div className="stat-label">Meals Ordered · {formatShortDateLabel(selectedDate)}</div>
          </div>
        </div>
      </div>

      {/* Participation Rate */}
      <div className="participation-card">
        <div className="participation-header">
          <h3>Participation Rate</h3>
          <span className="participation-percentage">{analytics.participationRate}%</span>
        </div>
        <div className="progress-bar">
          <div 
            className="progress-fill" 
            style={{ width: `${analytics.participationRate}%` }}
          ></div>
        </div>
        <p className="participation-text">
          {analytics.todayParticipants} of {analytics.totalEmployees} employees participating
        </p>
      </div>

      {/* Meal Distribution Chart */}
      <div className="chart-section">
        <h3>Meal Distribution · {formatShortDateLabel(selectedDate)}</h3>
        {(() => {
          const activeName = hoveredMeal ?? selectedMeal;
          const activeItem = activeName ? chartData.find((item) => item.name === activeName) : null;
          const positiveSlices = chartData.filter((item) => item.value > 0);
          let cursor = 0;
          const slices = positiveSlices.map((item) => {
            const sweep = (item.value / analytics.totalMealsOrdered) * 360;
            const start = cursor;
            const end = cursor + sweep;
            cursor = end;
            return { ...item, start, end, fullCircle: positiveSlices.length === 1 };
          });

          const toggleSlice = (name) => {
            setSelectedMeal((prev) => (prev === name ? null : name));
          };

          return (
            <>
              <div className="donut-chart-container">
                <svg
                  viewBox="0 0 216 216"
                  className="donut-chart"
                  onMouseLeave={() => setHoveredMeal(null)}
                >
                  {slices.length === 0 && (
                    <circle cx="108" cy="108" r="80" fill="none" stroke="#e2e8f0" strokeWidth="40" />
                  )}
                  {slices.map((slice) => {
                    const isActive = activeName === slice.name;
                    const isDimmed = Boolean(activeName) && !isActive;
                    const outerR = isActive ? 105 : 100;
                    const innerR = 60;
                    const sharedProps = {
                      key: slice.name,
                      className: `donut-slice ${isActive ? 'is-active' : ''} ${isDimmed ? 'is-dimmed' : ''}`,
                      role: 'button',
                      tabIndex: 0,
                      'aria-label': `${slice.name}: ${slice.value} ${slice.value === 1 ? 'meal' : 'meals'} (${slice.percentage}%)`,
                      onMouseEnter: () => setHoveredMeal(slice.name),
                      onFocus: () => setHoveredMeal(slice.name),
                      onBlur: () => setHoveredMeal(null),
                      onClick: () => toggleSlice(slice.name),
                      onKeyDown: (e) => {
                        if (e.key === 'Enter' || e.key === ' ') {
                          e.preventDefault();
                          toggleSlice(slice.name);
                        }
                      }
                    };
                    if (slice.fullCircle) {
                      return (
                        <circle
                          {...sharedProps}
                          cx="108"
                          cy="108"
                          r={(outerR + innerR) / 2}
                          fill="none"
                          stroke={slice.color}
                          strokeWidth={outerR - innerR}
                        />
                      );
                    }
                    return (
                      <path
                        {...sharedProps}
                        d={describeDonutSlice(108, 108, outerR, innerR, slice.start, slice.end)}
                        fill={slice.color}
                      />
                    );
                  })}
                  <circle
                    cx="108"
                    cy="108"
                    r="58"
                    fill="white"
                    onClick={() => setSelectedMeal(null)}
                    style={{ cursor: selectedMeal ? 'pointer' : 'default' }}
                  />
                  <text
                    x="108"
                    y="102"
                    textAnchor="middle"
                    fontSize="28"
                    fontWeight="bold"
                    fill={activeItem ? activeItem.color : '#0f172a'}
                    style={{ pointerEvents: 'none' }}
                  >
                    {activeItem ? activeItem.value : analytics.totalMealsOrdered}
                  </text>
                  <text
                    x="108"
                    y="122"
                    textAnchor="middle"
                    fontSize="12.5"
                    fontWeight="600"
                    fill="#64748b"
                    style={{ pointerEvents: 'none' }}
                  >
                    {activeItem
                      ? `${activeItem.name} · ${activeItem.percentage}%`
                      : analytics.totalMealsOrdered === 1 ? 'meal' : 'meals'}
                  </text>
                </svg>
              </div>

              <div className="chart-legend">
                {chartData.map((item) => {
                  const isActive = activeName === item.name;
                  return (
                    <button
                      key={item.name}
                      type="button"
                      className={`legend-item ${isActive ? 'is-active' : ''}`}
                      onMouseEnter={() => setHoveredMeal(item.name)}
                      onMouseLeave={() => setHoveredMeal(null)}
                      onClick={() => toggleSlice(item.name)}
                      aria-pressed={selectedMeal === item.name}
                    >
                      <span className="legend-color" style={{ background: item.color }}></span>
                      <span className="legend-label">{item.name}</span>
                    </button>
                  );
                })}
              </div>
            </>
          );
        })()}
      </div>

      {/* Meal Breakdown */}
      <div className="meal-breakdown-section">
        <h3>Meal Breakdown</h3>

        <div className="meal-breakdown-card">
          <div className="meal-icon-wrapper" style={{ background: '#fef3c7' }}>
            <Coffee size={26} className="meal-icon" style={{ color: '#d97706' }} />
          </div>
          <div className="meal-info">
            <h4>Breakfast</h4>
            <p>{analytics.breakfastOrders} orders</p>
          </div>
          <div className="meal-stats">
            <div className="meal-count">{analytics.breakfastOrders}</div>
            <div className="meal-percentage">{getMealPercentage(analytics.breakfastOrders)}%</div>
          </div>
        </div>

        <div className="meal-breakdown-card">
          <div className="meal-icon-wrapper" style={{ background: '#dcfce7' }}>
            <Soup size={26} className="meal-icon" style={{ color: '#16a34a' }} />
          </div>
          <div className="meal-info">
            <h4>Lunch</h4>
            <p>{analytics.lunchOrders} orders</p>
          </div>
          <div className="meal-stats">
            <div className="meal-count">{analytics.lunchOrders}</div>
            <div className="meal-percentage">{getMealPercentage(analytics.lunchOrders)}%</div>
          </div>
        </div>

        <div className="meal-breakdown-card">
          <div className="meal-icon-wrapper" style={{ background: '#f3e8ff' }}>
            <Cookie size={26} className="meal-icon" style={{ color: '#9333ea' }} />
          </div>
          <div className="meal-info">
            <h4>Snacks</h4>
            <p>{analytics.snacksOrders} orders</p>
          </div>
          <div className="meal-stats">
            <div className="meal-count">{analytics.snacksOrders}</div>
            <div className="meal-percentage">{getMealPercentage(analytics.snacksOrders)}%</div>
          </div>
        </div>

        <div className="meal-breakdown-card">
          <div className="meal-icon-wrapper" style={{ background: '#e0e7ff' }}>
            <ChefHat size={26} className="meal-icon" style={{ color: '#4f46e5' }} />
          </div>
          <div className="meal-info">
            <h4>Dinner</h4>
            <p>{analytics.dinnerOrders} orders</p>
          </div>
          <div className="meal-stats">
            <div className="meal-count">{analytics.dinnerOrders}</div>
            <div className="meal-percentage">{getMealPercentage(analytics.dinnerOrders)}%</div>
          </div>
        </div>
      </div>
    </div>
  );
};

export default AnalyticsDashboard;

